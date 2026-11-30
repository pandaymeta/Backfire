import { arenaFloorY, center, flameTickCount, kinds, point, type BossMode, Weapon, weapons } from './rules'

export type Levels = Record<Weapon, number>
export const bossStarMultipliers = { normal: 1, hard: 2, extreme: 3 } as const satisfies Record<BossMode, number>
type StarMultiplier = (typeof bossStarMultipliers)[BossMode]
// The three-star rating drives the reveal. Credit the multiplied amount to the profile.
export type Rewards = { coins: number; stars: number; starMultiplier?: StarMultiplier; combatMs: number; hits: number }
export type Profile = { coins: number; stars: number; levels: Levels; tutorialComplete?: boolean }
export type PracticeAction =
  | { type: 'load' }
  | { type: 'completeTutorial' }
  | { type: 'settle'; roundId: string; reward: Rewards }
  | { type: 'upgrade'; weapon: Weapon; expectedLevel: number }
export type PracticeProfile = { profile: Profile; roundId: string; bought?: boolean }
export type Standing = { rank: number; name: string; stars: number }
export type Leaderboard = { top: Standing[]; own?: Standing }
export const leaderboardLimit = 100

export const upgradeCosts = [10, 15, 20, 25, 30] as const
export const rewardRevealSeconds = 1.3
export const newProfile = (): Profile => ({
  coins: 0, stars: 0, levels: { flame: 0, ice: 0, rocket: 0, tesla: 0 }
})

// Older profiles only earned combat rewards after the guided fight unlocked combat.
export function hasCompletedTutorial(profile: Profile) {
  return profile.tutorialComplete === true || profile.coins > 0 || profile.stars > 0 ||
    kinds.some(weapon => profile.levels[weapon] > 0)
}

export const damage = {
  flameTick: 0.95, flameBurn: 1.1, ice: 4.15, rocket: 6.66, voltTick: 0.9, voltPop: 2.25
} as const

const totalDamage: Record<Weapon, number> = {
  flame: damage.flameTick * flameTickCount(false) + damage.flameBurn,
  ice: damage.ice, rocket: damage.rocket, tesla: damage.voltTick * 3 + damage.voltPop
}
const rangeUpgraded: Record<Weapon, number> = { flame: 9.9, ice: 19.5, rocket: 17.7, tesla: 19.2 }
const damageMultipliers = [1, 1.06, 1.12] as const
const cooldownMultipliers = [1, 0.94, 0.90] as const

// Stock damage, fire rate, and range ratings, before applying the upgrade steps.
const stockBars = { flame: [5, 4, 3], ice: [3, 5, 5], rocket: [5, 3, 5], tesla: [4, 4, 5] } as const
export const statRailSegments = 7

function weaponUpgrade(weapon: Weapon, level: number) {
  const damageSteps = Number(level >= 1) + Number(level >= 4)
  const fireRateSteps = Number(level >= 2) + Number(level >= 5)
  const rangeSteps = Number(level >= 3)
  return {
    multiplier: damageMultipliers[damageSteps],
    cooldownScale: cooldownMultipliers[fireRateSteps],
    range: rangeSteps ? rangeUpgraded[weapon] : weapons[weapon].range,
    damageSteps, fireRateSteps, rangeSteps
  }
}

export function bossStats(weapon: Weapon, level: number) {
  const base = weapons[weapon]
  const { cooldownScale, range } = weaponUpgrade(weapon, level)
  const rangeScale = range / base.range
  return { cooldown: base.bossCooldown * cooldownScale, reach: base.reach * rangeScale, rangeScale }
}

export function playerStats(weapon: Weapon, level: number) {
  const { multiplier, cooldownScale, range, damageSteps, fireRateSteps, rangeSteps } = weaponUpgrade(weapon, level)
  const cooldown = weapons[weapon].playerCooldown * cooldownScale
  const burstDamage = totalDamage[weapon] * multiplier
  const fireRate = 60 / cooldown
  const [damageBars, rateBars, rangeBars] = stockBars[weapon]
  return { multiplier, cooldown, range, burstDamage, fireRate,
    bars: [damageBars + damageSteps, rateBars + fireRateSteps, rangeBars + rangeSteps] }
}

export function awardedStars(reward: Rewards) {
  return reward.stars * (reward.starMultiplier ?? 1)
}

export const maxRoundStars = 3

export function roundRewards(won: boolean, heartsRemaining: number, combatMs: number, hits: number, coins: number,
  mode: BossMode = 'normal'): Rewards {
  const stars = won ? Math.min(maxRoundStars, Math.max(0, Math.ceil(heartsRemaining / 2))) : 0
  const starMultiplier = bossStarMultipliers[mode]
  return won && starMultiplier > 1 ? { coins, stars, starMultiplier, combatMs, hits } : { coins, stars, combatMs, hits }
}

export type PowerUpKind = 'heart' | 'speed'
export type PowerUpPickup = { kind: PowerUpKind; at: ReturnType<typeof point> }

export const speedBoostSeconds = 10
export const speedBoostScale = 1.6
export const speedRespawnSeconds = 20

export type CoinPickup = { id: number; at: ReturnType<typeof point> }
export type VialPickup = { weapon: Weapon; at: ReturnType<typeof point> }

export const coinRespawnSeconds = 10
export const pickupFlightSeconds = 0.34
export const pickupPulseSeconds = 0.32
// Leave clearance inside the plated ring, which starts at 26.28 m.
export const pickupFloorRadius = 24
export const pickupBossGateLimitZ = center.z + 18.75

export function pickupFloorPoint(turn: number, area: number, height: number) {
  const angle = turn * Math.PI * 2
  const radius = Math.sqrt(area) * pickupFloorRadius
  return point(center.x + Math.sin(angle) * radius, arenaFloorY + height, center.z + Math.cos(angle) * radius)
}

export function purchaseUpgrade(profile: Profile, weapon: Weapon, expectedLevel: number): Profile | undefined {
  if (!kinds.includes(weapon)) return
  const level = profile.levels[weapon]
  const cost = upgradeCosts[level]
  if (level !== expectedLevel || cost === undefined || profile.coins < cost) return
  return { ...profile, coins: profile.coins - cost, levels: { ...profile.levels, [weapon]: level + 1 } }
}
