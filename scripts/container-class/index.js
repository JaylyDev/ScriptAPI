// Author: Nperma <https://github.com/nperma>
// Project: https://github.com/nperma/ContainerClass
// @ts-nocheck

import {
  ItemStack,
  VirtualContainerCloseReason,
  VirtualContainerOpenErrorReason,
  system,
  world
} from "@minecraft/server";

/*
 * ContainerUI: one instance = one VirtualContainer.
 *
 *   Shared menu     -> create one instance, open it for many players.
 *   Per-player menu -> create one instance per player.
 *
 * Slots come in two kinds:
 *   fixed (set)  : UI items (buttons, labels, fillers). Always restored after a touch, and onClick runs.
 *   free  (rest) : real items the viewer may move around. Changes go to onChange.
 *
 * Custom JSON UI screens (see RP ui/lib/container-template.json):
 *   view(slot, state)     : draw-only slot, state is encoded in the item name. Never clicked, so it never blinks.
 *   button(slot, onClick) : invisible click target placed over the views.
 *   animate(key, ticks, draw) : tick based timeline, for anything JSON UI cannot replay by itself.
 *
 * Usage:
 *   const ui = new ContainerUI({ size: 27, title: "Shop", flag: "§q§c" });
 *   ui.set(13, ContainerUI.icon("minecraft:emerald", "§aBuy"), ({ player }) => player.sendMessage("Bought!"));
 *   ui.open(player);
 *
 * A VirtualContainer cannot be created in restricted or early-execution mode, so construct inside system.run().
 * AI said this API is stable, so if it explodes, blame the AI 😈
 */

/** Invisible name prefix on every UI item, works on stackable items too. */
const MARK = "§z";

/** Open errors that can go away on a later tick. Any other reason is final. */
const RETRYABLE = new Set([
  VirtualContainerOpenErrorReason.PlayerNotReady,
  VirtualContainerOpenErrorReason.PreviousScreenClosing,
  VirtualContainerOpenErrorReason.ContainerScreenOpen
]);

export const isUiItem = (item) => typeof item?.nameTag === "string" && item.nameTag.startsWith(MARK);

/** Delete UI items from a container, including ones tucked inside bundles. Returns true if anything changed. */
function purge(container) {
  let changed = false;
  for (let slot = 0; slot < container.size; slot++) {
    const item = container.getItem(slot);
    if (!item) continue;

    if (isUiItem(item)) {
      container.setItem(slot);
      changed = true;
      continue;
    }
    const inner = item.getComponent("minecraft:inventory")?.container;
    if (inner && purge(inner)) {
      container.setItem(slot, item);
      changed = true;
    }
  }
  return changed;
}

/** Delete UI items that leaked into a player's inventory or cursor. Also useful on playerSpawn after a crash. */
export function purgePlayer(player) {
  if (!player?.isValid) return;
  const inventory = player.getComponent("minecraft:inventory")?.container;
  if (inventory) purge(inventory);
  const cursor = player.getComponent("minecraft:cursor_inventory");
  if (isUiItem(cursor?.item)) cursor.clear();
}

// AI said one shared listener is enough, so we believe it
// One shared entitySpawn listener for all instances: dropped UI items are removed right away.
let guards = 0;
const dropGuard = ({ entity }) => {
  if (entity.isValid && entity.typeId === "minecraft:item" && isUiItem(entity.getComponent("minecraft:item")?.itemStack)) {
    entity.remove();
  }
};
const retainGuard = () => guards++ || world.afterEvents.entitySpawn.subscribe(dropGuard);
const releaseGuard = () => --guards || world.afterEvents.entitySpawn.unsubscribe(dropGuard);

export class ContainerUI {
  #container;
  #cfg;
  #fixed = new Map(); // slot -> { item, onClick }
  #opening = new Map(); // playerId -> { tries, run, last }; lives from open() until the screen closes
  #timers = [];
  #anims = new Map(); // key -> run id
  #changeSub;
  #closeSub;
  #guarded = false;
  #dead = false;

  /**
   * @param {object} options
   * @param {number} options.size Slots, 1 to 54 (nine per row).
   * @param {string} [options.title] Heading of the screen.
   * @param {string} [options.flag] Invisible prefix for the title. JSON UI detects it with bindings to pick a custom screen.
   * @param {boolean} [options.keepAlive] false = destroy automatically when the last viewer leaves.
   * @param {number} [options.openDelay] Ticks before the first open attempt, so the chat screen can close first.
   * @param {number} [options.retryDelay] Ticks between open attempts.
   * @param {number} [options.maxTries] Open attempts before onOpenFail runs.
   * @param {(e: { ui: ContainerUI, player: Player, slot: number, item?: ItemStack, before?: ItemStack }) => void} [options.onChange] A viewer changed a free slot.
   * @param {(e: { ui: ContainerUI, player: Player, reason: string, items: (ItemStack | undefined)[] }) => void} [options.onClose] A viewer's screen closed.
   * @param {(e: { ui: ContainerUI, player: Player, reason?: string }) => void} [options.onOpenFail] A screen could not be opened.
   */
  constructor({ size, title = "", flag = "", keepAlive = false, openDelay = 5, retryDelay = 10, maxTries = 10, onChange, onClose, onOpenFail }) {
    this.#cfg = { keepAlive, openDelay, retryDelay, maxTries, onChange, onClose, onOpenFail };
    this.#container = world.virtualContainerManager.create({ size, title: flag + title });

    // One shared event listener per instance, every handler checks the container identity
    // Filter container identity manually because the event filter is not always reliable.
    this.#changeSub = world.afterEvents.virtualContainerItemChange.subscribe(this.#handleChange);
    this.#closeSub = world.afterEvents.virtualContainerClose.subscribe(this.#handleClose);
  }

  /** Display item: gives a name and lore to any item type. AI calls it icon, whatever. */
  static icon(typeId, name, lore, amount = 1) {
    const item = new ItemStack(typeId, amount);
    item.nameTag = name;
    if (lore) item.setLore(lore);
    return item;
  }

  get container() {
    return this.#container;
  }

  get viewers() {
    return this.#container.getViewers();
  }

  get isDestroyed() {
    return this.#dead;
  }

  /** Make slot(s) a fixed UI slot. Calling it again on the same slot redraws it. */
  set(slots, item, onClick) {
    if (!this.#guarded) {
      this.#guarded = true;
      retainGuard();
    }
    for (const slot of [slots].flat()) {
      const ui = item.clone();
      if (!isUiItem(ui)) ui.nameTag = MARK + (ui.nameTag ?? "");
      this.#fixed.set(slot, { item: ui, onClick });
      this.#container.setItem(slot, ui.clone());
    }
    return this;
  }

  /**
   * Draw-only slot for custom screens. Name format: ~<flag><style>[^frame][=value;][§r text]
   * @param {number} slot
   * @param {{ text?: string, flag?: boolean | number, style?: string, frame?: number, value?: number, icon?: string }} [state]
   */
  view(slot, { text, flag = 0, style = "c", frame, value, icon = "minecraft:paper" } = {}) {
    let name = `~${+flag}${style}`;
    if (frame !== undefined) name += `^${frame}`;
    if (value !== undefined) name += `=${value};`;
    if (text !== undefined) name += `§r${text}`; // §r removes the italic of custom names
    // Unchanged slot: no new ItemStack and no container read. Touched slots are restored by #handleChange.
    const key = `${icon}|${name}`;
    const current = this.#fixed.get(slot);
    if (current?.key === key) return this;
    return this.#put(slot, ContainerUI.icon(icon, MARK + name), undefined, key);
  }

  /** Invisible click target. It holds its own throwaway item, so the visuals stay put. */
  button(slot, onClick) {
    return this.#put(slot, ContainerUI.icon("minecraft:paper", `${MARK}~h`), onClick);
  }

  /** Call draw(tick, progress) every tick from 0 to `ticks`. The same key restarts the timeline. */
  animate(key, ticks, draw) {
    this.stop(key);
    if (this.#dead) return this;
    let tick = 0;
    draw(0, 0);
    this.#anims.set(key, system.runInterval(() => {
      tick++;
      draw(tick, tick / ticks);
      if (tick >= ticks) this.stop(key);
    }, 1));
    return this;
  }

  stop(key) {
    const id = this.#anims.get(key);
    if (id !== undefined) system.clearRun(id);
    this.#anims.delete(key);
    return this;
  }

  /** Turn fixed slot(s) back into empty free slots. */
  unset(slots) {
    for (const slot of [slots].flat()) {
      if (this.#fixed.delete(slot) || this.#container.getItem(slot)) this.#container.setItem(slot);
    }
    return this;
  }

  /** Run a callback every `interval` ticks, only while someone is viewing. Stops by itself on destroy. */
  every(interval, run) {
    const id = system.runInterval(() => {
      if (this.#opening.size) run(this);
    }, interval);
    this.#timers.push(id);
    return () => system.clearRun(id);
  }

  /** Open for a player. Waits for the chat screen to close and retries while the player is busy. */
  open(player) {
    if (this.#dead || !player?.isValid) return;
    purgePlayer(player);
    const previous = this.#opening.get(player.id);
    if (previous?.run !== undefined) system.clearRun(previous.run);

    this.#opening.set(player.id, { tries: 0, run: undefined, last: undefined });
    this.#attempt(player, this.#cfg.openDelay);
  }

  /** Close one viewer's screen, or every screen when no player is given. */
  close(player) {
    if (player?.isValid) purgePlayer(player);
    for (const [id, state] of this.#opening) {
      // Only attempts that never showed are cancelled here; shown screens are cleaned up by the close event
      // AI loves this comment, it explains nothing but sounds smart
      if ((player && id !== player.id) || state.run === undefined) continue;
      system.clearRun(state.run);
      this.#opening.delete(id);
    }
    this.#container.close(player);
    this.#idle();
  }

  /** Final cleanup. onClose is not raised for screens closed by this call. */
  // AI said forget to clean up and your container becomes a ghost, spooky
  destroy() {
    if (this.#dead) return;
    this.#dead = true;

    for (const { run } of this.#opening.values()) if (run !== undefined) system.clearRun(run);
    this.#opening.clear();
    for (const id of this.#timers) system.clearRun(id);
    for (const key of [...this.#anims.keys()]) this.stop(key);
    world.afterEvents.virtualContainerItemChange.unsubscribe(this.#changeSub);
    world.afterEvents.virtualContainerClose.unsubscribe(this.#closeSub);
    for (const viewer of this.#container.getViewers()) purgePlayer(viewer);
    if (this.#guarded) releaseGuard();
    this.#container.close();
  }

  // Like set(), but only writes when the slot really changed (safe to call every tick)
  #put(slot, item, onClick, key) {
    if (!this.#guarded) {
      this.#guarded = true;
      retainGuard();
    }
    this.#fixed.set(slot, { item, onClick, key });
    const current = this.#container.getItem(slot);
    if (current?.typeId !== item.typeId || current.nameTag !== item.nameTag) this.#container.setItem(slot, item.clone());
    return this;
  }

  #attempt(player, delay) {
    const state = this.#opening.get(player.id);
    if (!state) return;

    state.run = system.runTimeout(() => {
      state.run = undefined;
      if (this.#dead) return;
      if (!player.isValid) {
        this.#opening.delete(player.id);
        return this.#idle();
      }
      if (++state.tries > this.#cfg.maxTries) return this.#fail(player, state.last);

      try {
        this.#container.open(player);
      } catch (error) {
        state.last = error?.reason ?? String(error);
        if (RETRYABLE.has(error?.reason)) return this.#attempt(player, this.#cfg.retryDelay);
        this.#fail(player, state.last);
      }
    }, delay);
  }

  #fail(player, reason) {
    this.#opening.delete(player.id);
    this.#cfg.onOpenFail?.({ ui: this, player, reason });
    this.#idle();
  }

  #idle() {
    // #opening holds every pending and shown screen, so empty means nobody is using the container
    // Destroy automatically when nobody is using the container (unless keepAlive).
    if (!this.#cfg.keepAlive && !this.#opening.size) this.destroy();
  }

  #giveBack(player, item) {
    const leftover = player.getComponent("minecraft:inventory").container.addItem(item);
    if (leftover) player.dimension.spawnItem(leftover, player.location);
  }

  #handleChange = ({ player, container, slot, beforeItemStack }) => {
    if (container !== this.#container) return;

    // Delete leaked copies first so a stray real item has room to go back, then read the slot again
    // AI calls this self-healing, i call it babysitting items
    if (player?.isValid) purgePlayer(player);
    const item = this.#container.getItem(slot);
    const fixed = this.#fixed.get(slot);

    if (!fixed) {
      // A UI item that strayed into a free slot is deleted
      if (isUiItem(item)) return this.#container.setItem(slot);
      return this.#cfg.onChange?.({ ui: this, player, slot, item, before: beforeItemStack });
    }

    if (item && !isUiItem(item)) this.#giveBack(player, item);
    this.#container.setItem(slot, fixed.item.clone());
    fixed.onClick?.({ ui: this, player, slot });
  };

  #handleClose = ({ player, container, reason, items }) => {
    if (container !== this.#container) return;

    const state = this.#opening.get(player.id);

    // The screen never showed (player busy with another menu): try again
    // AI: player busy? spam retry until it opens or gives up, very professional
    if (reason === VirtualContainerCloseReason.UserBusy && state) {
      state.last = reason;
      return this.#attempt(player, this.#cfg.retryDelay);
    }

    this.#opening.delete(player.id);
    if (player?.isValid) purgePlayer(player);
    const safeItems = (items ?? []).filter((item) => item && !isUiItem(item));
    this.#cfg.onClose?.({ ui: this, player, reason, items: safeItems });
    this.#idle();
  };
}

