import { awardedStars, leaderboardLimit, newProfile, purchaseUpgrade, type Leaderboard, type Profile, type Rewards } from './progression'
import { playerDisplayName, unnamedPlayer } from './playerName'
import { kinds, type Weapon } from './rules'

export interface RankedProgressStore {
  completeTutorial(wallet: string): Promise<void>
  settle(wallet: string, id: string, reward: Rewards, finishedAt: number): Promise<Profile>
  upgrade(wallet: string, weapon: Weapon, expectedLevel: number): Promise<{ profile: Profile; bought: boolean }>
  leaderboard(wallet: string): Promise<Leaderboard>
}

type Entry<T> = { key: string; value: T }
type Round = { wallet: string; name?: string; at: number; coins: number; stars: number; totalStars: number; combatMs: number }
type Upgrade = { at: number; weapon: Weapon; expectedLevel: number }
type Save = { name?: string; profile: Profile; settled: Set<string> }
type LookupNames = (wallets: readonly string[]) => Promise<ReadonlyMap<string, string | undefined>>

export interface NativeStorage {
  rounds(prefix: string): Promise<Entry<Round>[]>
  saveRound(key: string, value: Round): Promise<boolean>
  upgrades(wallet: string, prefix: string): Promise<Entry<Upgrade>[]>
  saveUpgrade(wallet: string, key: string, value: Upgrade): Promise<boolean>
  tutorialComplete(wallet: string): Promise<boolean>
  saveTutorial(wallet: string): Promise<boolean>
}

const roundPrefix = 'backfire-round-v1-'
const upgradePrefix = 'backfire-upgrade-v1-'
export const tutorialKey = 'backfire-tutorial-v1'

export function uniqueSaveId() {
  return Date.now().toString(36) + '-' +
    Math.random().toString(36).slice(2, 12) + Math.random().toString(36).slice(2, 12)
}

function credit(profile: Profile, round: Round): Profile {
  return { ...profile, coins: profile.coins + round.coins, stars: profile.stars + round.totalStars }
}

export class NativeRankedStore implements RankedProgressStore {
  private readonly saves = new Map<string, Save>()
  private readonly rounds = new Map<string, Round>()
  private readonly writes = new Map<string, Promise<void>>()
  private boardRead?: Promise<void>
  private boardReadAt = -Infinity

  constructor(private readonly storage: NativeStorage, private readonly lookupNames: LookupNames) {}

  async load(wallet: string, name?: string) {
    const [rounds, upgrades, tutorialComplete] = await Promise.all([
      this.storage.rounds(roundPrefix + wallet + '-'),
      this.storage.upgrades(wallet, upgradePrefix),
      this.storage.tutorialComplete(wallet)
    ])
    for (const round of rounds) this.rounds.set(round.key, round.value)
    // Individually acknowledged events survive overlapping server versions and stale reads.
    const walletRounds = [...this.rounds.entries()]
      .filter(([, round]) => round.wallet === wallet)
      .map(([key, value]) => ({ key, value }))
    const events = [...walletRounds, ...upgrades].sort((a, b) => {
      // Within the same millisecond, credit earnings before purchases and apply lower levels first.
      const aLevel = 'coins' in a.value ? -1 : a.value.expectedLevel
      const bLevel = 'coins' in b.value ? -1 : b.value.expectedLevel
      return a.value.at - b.value.at || aLevel - bLevel || a.key.localeCompare(b.key)
    })
    let profile = newProfile()
    for (const { value } of events) {
      if ('coins' in value) profile = credit(profile, value)
      else if (kinds.includes(value.weapon)) profile = purchaseUpgrade(profile, value.weapon, value.expectedLevel) ?? profile
    }
    if (tutorialComplete) profile = { ...profile, tutorialComplete: true }
    this.saves.set(wallet, { name: playerDisplayName(name), profile, settled: new Set(walletRounds.map(round => round.key)) })
    return profile
  }

  release(wallet: string) { this.saves.delete(wallet) }

  profile(wallet: string) { return this.saveFor(wallet).profile }

  hasSettled(wallet: string, id: string) {
    return this.saveFor(wallet).settled.has(roundPrefix + wallet + '-' + id)
  }

  completeTutorial(wallet: string) {
    return this.write(wallet, async save => {
      if (save.profile.tutorialComplete) return
      if (!await this.storage.saveTutorial(wallet)) throw new Error('Tutorial progress was not written')
      save.profile = { ...save.profile, tutorialComplete: true }
    })
  }

  settle(wallet: string, id: string, reward: Rewards, finishedAt: number) {
    return this.write(wallet, async save => {
      const key = roundPrefix + wallet + '-' + id
      if (save.settled.has(key)) return save.profile
      const round = { wallet, ...(save.name ? { name: save.name } : {}), at: finishedAt, coins: reward.coins, stars: reward.stars,
        totalStars: awardedStars(reward), combatMs: reward.combatMs }
      if (!await this.storage.saveRound(key, round)) throw new Error('Round rewards were not written')
      this.rounds.set(key, round)
      save.settled.add(key)
      save.profile = credit(save.profile, round)
      return save.profile
    })
  }

  upgrade(wallet: string, weapon: Weapon, expectedLevel: number) {
    return this.write(wallet, async save => {
      const updated = purchaseUpgrade(save.profile, weapon, expectedLevel)
      if (!updated) return { profile: save.profile, bought: false }
      const upgrade = { at: Date.now(), weapon, expectedLevel }
      if (!await this.storage.saveUpgrade(wallet, upgradePrefix + uniqueSaveId(), upgrade)) {
        throw new Error('Weapon upgrade was not written')
      }
      save.profile = updated
      return { profile: updated, bought: true }
    })
  }

  async leaderboard(wallet: string): Promise<Leaderboard> {
    if (Date.now() - this.boardReadAt >= 2500) {
      this.boardRead ??= this.refreshLeaderboard().finally(() => { this.boardRead = undefined })
      await this.boardRead
    }
    const totals = new Map<string, { wallet: string; name?: string; stars: number; bestStars: number; bestMs: number; nameAt: number }>()
    for (const round of this.rounds.values()) {
      let player = totals.get(round.wallet)
      if (!player) {
        player = { wallet: round.wallet, stars: 0, bestStars: 0, bestMs: Infinity, nameAt: -Infinity }
        totals.set(round.wallet, player)
      }
      if (round.at >= player.nameAt) {
        const name = playerDisplayName(round.name)
        if (name) {
          player.name = name
          player.nameAt = round.at
        }
      }
      if (!round.totalStars) continue
      player.stars += round.totalStars
      if (round.stars > player.bestStars || round.stars === player.bestStars && round.combatMs < player.bestMs) {
        player.bestStars = round.stars
        player.bestMs = round.combatMs
      }
    }
    const ordered = [...totals.values()].filter(player => player.stars > 0).sort((a, b) =>
      b.stars - a.stars || b.bestStars - a.bestStars || a.bestMs - b.bestMs || a.wallet.localeCompare(b.wallet))
    const own = ordered.findIndex(player => player.wallet === wallet)
    const top = ordered.slice(0, leaderboardLimit)
    const wallets = top.map(player => player.wallet)
    if (own >= leaderboardLimit) wallets.push(wallet)
    const names = await this.lookupNames(wallets)
    const standing = (player: typeof ordered[number], index: number) => ({
      rank: index + 1,
      name: names.get(player.wallet) ?? this.saves.get(player.wallet)?.name ?? player.name ?? unnamedPlayer,
      stars: player.stars
    })
    const rows = top.map(standing)
    return { top: rows, ...(own >= 0 ? { own: rows[own] ?? standing(ordered[own], own) } : {}) }
  }

  private async refreshLeaderboard() {
    for (const entry of await this.storage.rounds(roundPrefix)) this.rounds.set(entry.key, entry.value)
    this.boardReadAt = Date.now()
  }

  private write<T>(wallet: string, action: (save: Save) => Promise<T>) {
    const save = this.saveFor(wallet)
    const result = (this.writes.get(wallet) ?? Promise.resolve()).then(() => action(save))
    const tail = result.then(() => {}, () => {})
    this.writes.set(wallet, tail)
    void tail.then(() => {
      if (this.writes.get(wallet) === tail) this.writes.delete(wallet)
    })
    return result
  }

  private saveFor(wallet: string) {
    const save = this.saves.get(wallet)
    if (!save) throw new Error('Backfire profile must be loaded before saving')
    return save
  }
}
