# ContainerClass (ContainerUI)

A wrapper around Minecraft Bedrock `VirtualContainer` for the Script API.

One `ContainerUI` instance represents one virtual container that can be shared by many players or created per player.

## Features

- `size` from 9–54 slots, `title`, and `flag` prefix for custom JSON UI screens.
- **Fixed** slots (`set`, `view`, `button`): UI items that are automatically restored when touched, and `onClick` runs.
- **Free** slots: real items that players can move around; changes are passed to `onChange`.
- `onClose` receives any remaining items in free slots (safe to return to the player's inventory).
- Automatic retry when the player is still busy with another screen (`UserBusy`, chat screen, etc.).
- `every()` for periodic callbacks while the container is in use.
- `animate()` for tick-based animations.
- `purgePlayer()` to remove leaked UI items from a player's inventory/cursor.
- Automatic destroy when the last viewer leaves (unless `keepAlive: true`).

## Usage

```js
import { system } from "@minecraft/server";
import { ContainerUI } from "./index.js";

system.run(() => {
  const ui = new ContainerUI({
    size: 27,
    title: "§0Menu",
    onClose: ({ player, items }) => {
      const inv = player.getComponent("minecraft:inventory")?.container;
      for (const item of items) {
        if (!item || !inv) continue;
        const leftover = inv.addItem(item);
        if (leftover) player.dimension.spawnItem(leftover, player.location);
      }
    }
  });

  const filler = ContainerUI.icon("minecraft:gray_stained_glass_pane", "§8 ");
  ui.set([0, 1, 2, 3, 4, 5, 6, 7, 8], filler);
  ui.set(
    11,
    ContainerUI.icon("minecraft:emerald", "§aHello", ["§7Click me"]),
    ({ player }) => player.sendMessage("§aHello!")
  );
  ui.set(
    15,
    ContainerUI.icon("minecraft:barrier", "§cClose"),
    ({ ui, player }) => ui.close(player)
  );

  ui.open(player);
});
```

`VirtualContainer` cannot be created in restricted or early execution mode, so create instances inside `system.run()` or an event handler.

## API

### `new ContainerUI(options)`

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `size` | `number` | — | Number of slots, 9–54 |
| `title` | `string` | `""` | Screen title |
| `flag` | `string` | `""` | Title prefix used by JSON UI to detect a custom screen |
| `keepAlive` | `boolean` | `false` | `true` = do not auto-destroy when no viewers remain |
| `openDelay` | `number` | `5` | Ticks to delay before the first open attempt |
| `retryDelay` | `number` | `10` | Ticks between open attempts |
| `maxTries` | `number` | `10` | Maximum open attempts |
| `onChange` | `function` | — | `({ ui, player, slot, item, before })` when a free slot changes |
| `onClose` | `function` | — | `({ ui, player, reason, items })` when the screen closes |
| `onOpenFail` | `function` | — | `({ ui, player, reason })` if opening fails |

### Static

- `ContainerUI.icon(typeId, name, lore?, amount = 1)` — create a display item.

### Instance

- `set(slots, item, onClick?)` — make slot(s) fixed/buttons. `slots` can be a number or an array.
- `unset(slots)` — turn fixed slot(s) into empty free slots.
- `view(slot, state)` — draw-only slot for custom JSON UI.
- `button(slot, onClick)` — invisible click target for custom JSON UI.
- `animate(key, ticks, draw)` — run `draw(tick, progress)` every tick until `ticks`.
- `stop(key)` — stop an animation.
- `every(interval, run)` — run `run(ui)` every `interval` ticks while someone is viewing.
- `open(player)` — open the container for a player with automatic retries.
- `close(player?)` — close the screen for a specific player or all players.
- `destroy()` — full cleanup (unsubscribe events, clear timers, close the container).
- `container` — access the underlying `VirtualContainer`.
- `viewers` — current active viewers.
- `isDestroyed` — destruction status.

### Extra exports

- `isUiItem(item)` — check whether an item is an internal UI item.
- `purgePlayer(player)` — remove UI items from a player's inventory/cursor.

## Credits

Written by [Nperma](https://github.com/nperma)
