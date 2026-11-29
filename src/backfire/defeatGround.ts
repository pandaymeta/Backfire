import { arenaFloorY, type Point } from './rules'

export const defeatDepths = [0.06, 0.35, 0.45, 0.55, 0.65, 0.75, 0.85, 0.95] as const

export function defeatGroundLevel(player: Point) {
  const depth = player.y - arenaFloorY + 0.01
  // Use the shallow emote on the stone and when the player is supported by a raised prop.
  return depth <= (defeatDepths[0] + defeatDepths[1]) / 2 || depth > 0.36 ? 0 : 1
}
