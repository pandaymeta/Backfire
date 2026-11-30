import { spawnPoints } from '../../scene.json'
import { sceneBounds } from '../sceneBounds'

export const flameTickInterval = 0.16
export const flameTickCount = (ultimate: boolean) => ultimate ? 9 : 5
export const flameBurnSeconds = 2
export const flameHitFlareSeconds = 0.6
export const wardenVoltStrikeSeconds = (ultimate: boolean) => ultimate ? 0.42 : 0.25

export type Weapon = 'flame' | 'ice' | 'rocket' | 'tesla'
export type Side = 'L' | 'R'
export type Point = { x: number; y: number; z: number }
export type Stage = 1 | 2 | 3
export type Phase = 'READY' | 'INTRO' | `SELECT_${Stage}` | `FIGHT_${Stage}` | 'REFORGE' | 'REFORGE_3' | 'RESULT'

export const isFight = (phase: Phase) => phase.startsWith('FIGHT_')
export const isSelection = (phase: Phase) => phase.startsWith('SELECT_')

export function phaseStage(phase: Phase, result?: Stage): Stage {
  if (phase === 'RESULT') return result ?? 1
  if (phase.endsWith('_3')) return 3
  return phase === 'REFORGE' || phase.endsWith('_2') ? 2 : 1
}
export type Shape =
  | { kind: 'disk'; at: Point; radius: number }
  | { kind: 'ring'; at: Point; radius: number; inner: number }
  | { kind: 'line'; at: Point; end: Point; width: number; solid?: true }
  | { kind: 'cone'; at: Point; end: Point; width: number }

export function cardDealTiming(slot: number) {
  const turns = 2 + slot
  const secondsPerTurn = 0.30
  const settleSeconds = 0.06
  const start = 0.14
  const spinSeconds = (turns + 0.5) * secondsPerTurn
  return { turns, start, spinSeconds, end: start + spinSeconds + settleSeconds }
}

export const cryoFreezeSeconds = 2
export const playerKnockdownSeconds = 26 / 30
export const playerJogSpeed = 9
export const playerRunSpeed = 11
export const playerDash = { impulse: 12, cooldown: 1.2, movementCredit: 3.8, creditWindow: 0.32 } as const

export const weapons = {
  flame: { title: 'Flameburst', range: 9, reach: 27, playerCooldown: 5.41, bossCooldown: 6.60, tint: [1, 0.37, 0.08] },
  ice: { title: 'Cryocannon', range: 18, reach: 51.75, playerCooldown: 3.94, bossCooldown: 4.80, tint: [0.29, 0.86, 1] },
  rocket: { title: 'Rocket Shotgun', range: 16.5, reach: 49.5, playerCooldown: 6.56, bossCooldown: 8.00, tint: [1, 0.76, 0.18] },
  tesla: { title: 'Volt Rifle', range: 18, reach: 54, playerCooldown: 4.76, bossCooldown: 5.80, tint: [0.77, 0.34, 1] }
} as const
export const kinds: Weapon[] = ['flame', 'ice', 'rocket', 'tesla']

export function draw(previous?: readonly Weapon[], random = Math.random): Weapon[] {
  const deals: Weapon[][] = []
  for (const first of kinds) for (const second of kinds) for (const third of kinds) {
    if (first === second || first === third || second === third) continue
    if (previous?.[0] === first && previous[1] === second && previous[2] === third) continue
    deals.push([first, second, third])
  }
  return deals[Math.floor(random() * deals.length)]
}

export function assign(cards: readonly Weapon[], slot: number) {
  const [L, R] = cards.filter((_, i) => i !== slot)
  return { player: cards[slot], L, R }
}

export const point = (x: number, y: number, z: number): Point => ({ x, y, z })
// Matches the flat stone mesh and the lowered circle collider in the arena.
export const arenaFloorY = 84.5
export const arenaRecoveryRadius = 33.5
export const center = point(
  (sceneBounds.minX + sceneBounds.maxX) / 2, 85, (sceneBounds.minZ + sceneBounds.maxZ) / 2
)

type SpawnCoordinate = number | number[]
const arenaSpawnPoints: { default?: boolean; position: Record<keyof Point, SpawnCoordinate> }[] = spawnPoints
const arenaSpawn = (arenaSpawnPoints.find(entry => entry.default) ?? arenaSpawnPoints[0])?.position

function spawnCoordinate(value: SpawnCoordinate) {
  return typeof value === 'number' ? value : (Math.min(...value) + Math.max(...value)) / 2
}

export const spawn = arenaSpawn
  ? point(spawnCoordinate(arenaSpawn.x), Math.min(spawnCoordinate(arenaSpawn.y), arenaFloorY + 0.10),
    spawnCoordinate(arenaSpawn.z))
  : point(center.x, arenaFloorY + 0.10, center.z - 21)
export const ground = (p: Point) => point(p.x, arenaFloorY, p.z)
export const distanceXZ = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z)
export const clamp01 = (n: number) => Math.min(1, Math.max(0, n))
const arenaRadius = 25.3

export function playerKnockback(player: Point, attacker: Point) {
  const separation = distanceXZ(player, attacker)
  const x = separation > 0.01 ? (player.x - attacker.x) / separation : 0
  const z = separation > 0.01 ? (player.z - attacker.z) / separation : 1
  const radialX = player.x - center.x
  const radialZ = player.z - center.z
  const outward = radialX * x + radialZ * z
  const boundary = outward ** 2 + arenaRadius ** 2 - radialX ** 2 - radialZ ** 2
  // Reduce the impulse when there's less room between the player and the arena edge.
  const fullReach = 2.7
  const reach = boundary < 0 ? 0 : Math.min(fullReach, Math.max(0, Math.sqrt(boundary) - outward))
  if (reach === 0) return
  const strength = 14.1 * (reach / fullReach)
  return { impulse: point(x * strength, 0, z * strength), reach }
}

export function withinArena(p: Point, radius = arenaRadius): Point {
  const scale = Math.min(1, radius / distanceXZ(center, p))
  return point(center.x + (p.x - center.x) * scale, p.y, center.z + (p.z - center.z) * scale)
}

export function aimGuideVisible(cooldown: number, remaining: number) {
  return remaining === 0 || cooldown - remaining >= 1
}

export function groundAimPoint(player: Point, camera: Point, direction: Point, range: number): Point {
  const floor = ground(player).y
  const horizontal = Math.hypot(direction.x, direction.z)
  const floorTime = direction.y < -0.00001 && camera.y >= floor
    ? (floor - camera.y) / direction.y : undefined
  const target = floorTime === undefined
    ? point(player.x + direction.x * range / Math.max(horizontal, 0.00001), floor,
      player.z + direction.z * range / Math.max(horizontal, 0.00001))
    : point(camera.x + direction.x * floorTime, floor, camera.z + direction.z * floorTime)
  const scale = Math.min(1, range / Math.max(distanceXZ(player, target), 0.00001))
  return withinArena(point(player.x + (target.x - player.x) * scale, floor, player.z + (target.z - player.z) * scale))
}

export function projectilePoint(
  from: Point, to: Point, progress: number, rise = Math.min(2.7, 0.95 + distanceXZ(from, to) * 0.16)
): Point {
  return point(
    from.x + (to.x - from.x) * progress,
    from.y + (to.y - from.y) * progress + 4 * rise * progress * (1 - progress),
    from.z + (to.z - from.z) * progress
  )
}

export function contains(s: Shape, p: Point) {
  if (s.kind === 'disk') return distanceXZ(s.at, p) <= s.radius
  if (s.kind === 'ring') {
    const d = distanceXZ(s.at, p)
    return d <= s.radius && d >= s.inner
  }
  const dx = s.end.x - s.at.x
  const dz = s.end.z - s.at.z
  const length = Math.hypot(dx, dz)
  if (length < 0.01) return false
  const x = p.x - s.at.x
  const z = p.z - s.at.z
  const along = (x * dx + z * dz) / length
  const across = Math.abs(x * dz - z * dx) / length
  return along >= 0 && along <= length && across <= (s.kind === 'line' ? s.width * 0.5 : s.width * 0.5 * along / length)
}

export function raySphere(origin: Point, direction: Point, center: Point, radius: number) {
  const x = origin.x - center.x, y = origin.y - center.y, z = origin.z - center.z
  const along = x * direction.x + y * direction.y + z * direction.z
  const delta = along * along - (x * x + y * y + z * z - radius * radius)
  if (delta < 0) return Infinity
  const near = -along - Math.sqrt(delta)
  return near >= 0 ? near : Infinity
}

export const playerHeartCount = 5
export const wardenHeartCount = 5
const wardenHpPerHeart = 20
export const wardenMaxHp = wardenHeartCount * wardenHpPerHeart
const wardenHalfCount = wardenHeartCount * 2
export const bossHpByMode = { normal: wardenMaxHp, hard: wardenMaxHp * 2, extreme: wardenMaxHp * 3 } as const
export type BossMode = keyof typeof bossHpByMode
export const bossModes = Object.keys(bossHpByMode) as BossMode[]

export function isBossMode(value: unknown): value is BossMode {
  return bossModes.some(mode => mode === value)
}

// Each phase consumes one, two, and two hearts respectively.
const wardenHeartsAfterPhase = { 1: 4, 2: 2, 3: 0 } as const

export function wardenPhaseFloor(stage: Stage, maxHp: number) {
  return maxHp * wardenHeartsAfterPhase[stage] / wardenHeartCount
}

export function wardenHeartHalves(hp: number, maxHp = wardenMaxHp) {
  // Deplete a half only after the player has dealt its full damage threshold.
  return Math.ceil(clamp01(hp / maxHp) * wardenHalfCount)
}


export type WardenTravel = 'idle' | 'chase' | 'retreat' | 'strafe'

// A small gap between entering and leaving each range keeps the gait steady near its boundary.
export function wardenTravel(previous: WardenTravel, distance: number, goal: number, canStrafe: boolean): WardenTravel {
  if (distance < (previous === 'retreat' ? 3.9 : 3.1)) return 'retreat'
  if (distance > goal + (previous === 'chase' ? 0.08 : 0.8)) return 'chase'
  return canStrafe ? 'strafe' : 'idle'
}
