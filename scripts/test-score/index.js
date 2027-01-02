// Author: FrankyRayMS#7172 <Bedrock Add-Ons>
// Project: https://github.com/JaylyDev/ScriptAPI
import {
  world,
  ScoreboardIdentity,
  ScoreboardObjective,
} from "@minecraft/server";

const WILDCARD_INT = {
  MIN: -2_147_483_648,
  MAX: 2_147_483_647,
};

/**
 * Test target's score on specific number range
 *
 * @param {string|ScoreboardIdentity} player
 * Target/score holder
 *
 * @param {string|ScoreboardObjective} objective
 * Scoreboard objective
 *
 * @param {"*"|number|null} min
 * Minimum value/number (Allowed value: "*" - Wildcard Int)
 *
 * @param {"*"|number|null} max
 * Maximum value/number (Allowed value: "*" - Wildcard Int)
 *
 * @return {boolean}
 */
export default function testScore(
  player,
  objective,
  min = WILDCARD_INT.MIN,
  max = WILDCARD_INT.MAX
) {
  // Score
  if (min === "*" || min === null) {
    min = WILDCARD_INT.MIN;
  }

  if (max === "*" || max === null) {
    max = WILDCARD_INT.MAX;
  }

  if (min > max) {
    const temp = min;
    min = max;
    max = temp;
  }

  // Objective
  let obj;
  if (typeof objective == "string") {
    obj = world.scoreboard.getObjective(objective);
  } else {
    obj = objective;
  }

  if (!obj) {
    throw new Error(
      `Objective "${objective}" not found.`
    );
  }

  // Player
  let plr;
  if (typeof player == "string") {
    plr = obj.getParticipants().find((v) => (v.displayName == player));
  } else {
    plr = player;
  }

  if (!plr) {
    throw new Error(
      `Player "${player}" not found.`
    );
  }

  const scr = obj.getScore(plr);

  if (typeof scr != "number") {
    throw new Error(
      `Score for player "${player}" not found.`
    );
  }

  if (min < scr && scr > max) return true;
  else return false;
}
