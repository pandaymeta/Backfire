import assert from 'node:assert/strict'
import { Vector3 } from '@dcl/sdk/math'
import { randomUUID } from 'node:crypto'
import { WebSocket } from 'ws'
import { startRankedService } from '../src/main'
import { Authenticator, AUTH_CHAIN_HEADER_PREFIX, AUTH_METADATA_HEADER, AUTH_TIMESTAMP_HEADER } from '@dcl/crypto'
import { PGlite } from '@electric-sql/pglite'
import { Battle, BattleEffects } from '../../src/backfire/battle'
import type { Hover } from '../../src/backfire/aim'
import { awardedStars, bossStats, coinRespawnSeconds, hasCompletedTutorial, newProfile, pickupFloorPoint, playerStats, purchaseUpgrade, roundRewards, speedBoostSeconds, speedRespawnSeconds, statRailSegments, upgradeCosts } from '../../src/backfire/progression'
import { aimGuideVisible, arenaFloorY, arenaRecoveryRadius, center, contains, cryoFreezeSeconds, distanceXZ, flameBurnSeconds, flameHitFlareSeconds, flameTickCount, ground, groundAimPoint, kinds, playerKnockback, playerKnockdownSeconds, point, projectilePoint, raySphere, spawn, Stage, wardenHeartCount, wardenHeartHalves, wardenMaxHp, Weapon, weapons } from '../../src/backfire/rules'
import { basicFields } from '../../src/backfire/patterns'
import { MissileFlight, missilePoint, salvoTargets } from '../../src/backfire/rockets'
import { redBodyPulse, WardenMotion, weakPointParts } from '../../src/backfire/wardenMotion'
import { encodeSoloTape, SoloRun, type SoloTape, type SoloTicket, verifySoloRun, verifySoloTutorial } from '../../src/backfire/soloRun'
import { authenticate } from '../src/auth'
import { RankedRun } from '../src/rankedRun'
import { NativeRankedStore, type NativeStorage } from '../../src/backfire/rankedStore'
import { Repository, type Database } from '../src/repository'
import type { Leaderboard } from '../../src/backfire/progression'
import type { ClientMessage, ServerMessage, Snapshot } from '../../src/backfire/wire'
import type { IncomingMessage } from 'node:http'

const arenaPoint = (x: number, y: number, z: number) => point(center.x + x, center.y + y, center.z + z)
const wallet = (n: number) => '0x' + n.toString(16).padStart(40, '0')
const reward = (stars: number, coins = 0, combatMs = 211_000) => ({ stars, coins, combatMs, hits: 0 })

async function checkNativeLeaderboardNames() {
  const rounds: Awaited<ReturnType<NativeStorage['rounds']>> = []
  const storage: NativeStorage = {
    rounds: async prefix => rounds.filter(round => round.key.startsWith(prefix)),
    saveRound: async (key, value) => { rounds.push({ key, value }); return true },
    upgrades: async () => [],
    saveUpgrade: async () => true,
    tutorialComplete: async () => false,
    saveTutorial: async () => true
  }
  const one = wallet(1), two = wallet(2), three = wallet(3)
  const legacyWallet = (id: string) => id.slice(0, 6) + '\u0393\u00c7\u00aa' + id.slice(-4)
  function oldRound(id: string, name: string, at: number, stars: number) {
    rounds.push({ key: 'backfire-round-v1-' + id + '-' + at,
      value: { wallet: id, name, at, coins: 0, stars, totalStars: stars, combatMs: 200_000 } })
  }
  oldRound(one, legacyWallet(one), 1, 1)
  oldRound(two, 'Saved name', 1, 2)
  oldRound(two, legacyWallet(two), 2, 1)
  oldRound(three, legacyWallet(three), 1, 1)
  for (let i = 4; i <= 102; i++) oldRound(wallet(i), 'Player ' + i, 1, 2)

  const store = new NativeRankedStore(storage, async ids => {
    assert.equal(ids.length, 101)
    assert(ids.includes(one))
    return new Map([[one, 'Current name']])
  })
  const board = await store.leaderboard(one)
  assert.equal(board.top.length, 100)
  assert.deepEqual(board.top[0], { rank: 1, name: 'Saved name', stars: 3 })
  assert.deepEqual(board.own, { rank: 101, name: 'Current name', stars: 1 })

  const unavailable = new NativeRankedStore(storage, async () => new Map())
  assert.deepEqual((await unavailable.leaderboard(three)).own, { rank: 102, name: 'Unnamed player', stars: 1 })
  assert.equal(rounds[0].value.name, legacyWallet(one))
}

async function checkNativeWeaponUpgradeSaves() {
  const rounds: Awaited<ReturnType<NativeStorage['rounds']>> = []
  const upgrades: Awaited<ReturnType<NativeStorage['upgrades']>> = []
  const player = wallet(1)
  let allowWrite = false
  let writeAttempts = 0
  const storage: NativeStorage = {
    rounds: async prefix => rounds.filter(round => round.key.startsWith(prefix)),
    saveRound: async (key, value) => {
      rounds.push({ key, value })
      return true
    },
    upgrades: async (owner, prefix) => owner === player ? upgrades.filter(upgrade => upgrade.key.startsWith(prefix)) : [],
    saveUpgrade: async (owner, key, value) => {
      assert.equal(owner, player)
      writeAttempts++
      if (allowWrite) upgrades.push({ key, value })
      return allowWrite
    },
    tutorialComplete: async () => false,
    saveTutorial: async () => true
  }
  const openStore = () => new NativeRankedStore(storage, async () => new Map())
  const store = openStore()
  await store.load(player)
  assert.equal((await store.upgrade(player, 'flame', 0)).bought, false)
  const funded = await store.settle(player, 'coins', reward(0, 27), 1)
  assert.equal(writeAttempts, 0)

  await assert.rejects(store.upgrade(player, 'flame', 0), /Weapon upgrade was not written/)
  assert.deepEqual(store.profile(player), funded)
  assert.equal(upgrades.length, 0)

  allowWrite = true
  const [purchase, duplicate] = await Promise.all([
    store.upgrade(player, 'flame', 0), store.upgrade(player, 'flame', 0)
  ])
  assert.equal(purchase.bought, true)
  assert.equal(purchase.profile.levels.flame, 1)
  assert.equal(purchase.profile.coins, 17)
  assert.equal(duplicate.bought, false)
  assert.equal(writeAttempts, 2)
  assert.equal(upgrades.length, 1)

  const rejoined = openStore()
  assert.deepEqual(await rejoined.load(player), purchase.profile)
  const next = await rejoined.upgrade(player, 'flame', 1)
  assert.equal(next.bought, true)
  assert.equal(next.profile.levels.flame, 2)
  assert.equal(next.profile.coins, 2)
  // Random key suffixes can list the later upgrade first when timestamps tie.
  upgrades[0].key = 'backfire-upgrade-v1-z'
  upgrades[1].key = 'backfire-upgrade-v1-a'
  upgrades[1].value.at = upgrades[0].value.at
  assert.deepEqual(await openStore().load(player), next.profile)
  assert.deepEqual(await openStore().load(wallet(2)), newProfile())
}

function checkRules() {
  const shove = playerKnockback(point(center.x + 10, 0, center.z), center)
  assert.deepEqual(shove, { impulse: point(14.1, 0, 0), reach: 2.7 })
  const edgeShove = playerKnockback(point(center.x + 25, 0, center.z), center)
  assert(edgeShove && Math.abs(edgeShove.reach - 0.3) < 1e-9)
  assert.equal(playerKnockback(point(center.x + 25.4, 0, center.z), center), undefined)
  assert.deepEqual(roundRewards(true, 5, 430_000, 0, 4), { stars: 3, coins: 4, combatMs: 430_000, hits: 0 })
  for (const [mode, totals] of [
    ['normal', [1, 1, 2, 2, 3]], ['hard', [2, 2, 4, 4, 6]], ['extreme', [3, 3, 6, 6, 9]]
  ] as const) {
    const rewards = [1, 2, 3, 4, 5].map(hearts => roundRewards(true, hearts, 430_000, 5 - hearts, 4, mode))
    assert.deepEqual(rewards.map(reward => reward.stars), [1, 1, 2, 2, 3], mode)
    assert.deepEqual(rewards.map(awardedStars), totals, mode)
  }
  assert.deepEqual(roundRewards(false, 2, 170_000, 1, 7), { stars: 0, coins: 7, combatMs: 170_000, hits: 1 })
  assert.equal(roundRewards(true, 3, 180_000, 0, 0).coins, 0)
  assert.equal(awardedStars(roundRewards(true, 1, 180_000, 2, 0, 'hard')), 2)
  assert.equal(awardedStars(roundRewards(false, 2, 180_000, 2, 5, 'extreme')), 0)
  assert.deepEqual(upgradeCosts, [10, 15, 20, 25, 30])
  assert.equal(coinRespawnSeconds, 10)
  assert.deepEqual(pickupFloorPoint(0, 0, 0.86), point(center.x, arenaFloorY + 0.86, center.z))
  assert.equal(distanceXZ(center, pickupFloorPoint(0.25, 0.25, 0.86)), 12)
  assert.equal(distanceXZ(center, pickupFloorPoint(0.25, 1, 0.86)), 24)
  assert.notDeepEqual(pickupFloorPoint(0.25, 0.25, 0.86), pickupFloorPoint(0.75, 0.25, 0.86))
  const launch = arenaPoint(0, 1, -2), close = arenaPoint(0, 2, 0)
  assert.deepEqual(projectilePoint(launch, close, 0), launch)
  assert.deepEqual(projectilePoint(launch, close, 1), close)
  assert(projectilePoint(launch, close, 0.5).y > Math.max(launch.y, close.y))
  const whiteTip = groundAimPoint(arenaPoint(0, 0.1, 0), arenaPoint(0, 10, 0), point(0, -0.05, 1), 6)
  assert.deepEqual(whiteTip, ground(arenaPoint(0, 0, 6)))
  assert.equal(wardenHeartCount, 5)
  assert.equal(wardenMaxHp, 100)
  assert.deepEqual([110, 100, 90.01, 90, 80.01, 80, 70, 60, 50, 40.01, 40, 25, 1, 0].map(hp => wardenHeartHalves(hp)),
    [10, 10, 10, 9, 9, 8, 7, 6, 5, 5, 4, 3, 1, 0])
  assert.deepEqual([0, 1, 4].map(level => playerStats('flame', level).bars[0]), [5, 6, 7])
  // Both Flameburst triangles retain their proportions when the aim or muzzle shifts.
  for (const ultimate of [false, true]) {
    for (const level of [0, 5]) {
      const { reach, rangeScale } = bossStats('flame', level)
      const expectedLength = (ultimate ? 27 : 21) * rangeScale
      const expectedWidth = (ultimate ? 17 : 12) * rangeScale
      const muzzle = arenaPoint(0, 3, 21)
      for (const [origin, target] of [
        [arenaPoint(0, 3, -3), arenaPoint(0, 0.1, -5)],
        [arenaPoint(0, 3, -3), arenaPoint(-8, 0.1, -22)],
        [muzzle, arenaPoint(0, 0.1, 24.4)],
        [muzzle, ground(muzzle)]
      ]) {
        const [{ shape }] = basicFields('flame', origin, target, reach, ultimate)
        assert(shape.kind === 'cone')
        assert.deepEqual(shape.at, ground(origin))
        assert(Math.abs(distanceXZ(shape.at, shape.end) - expectedLength) < 1e-9)
        assert(Math.abs(shape.width - expectedWidth) < 1e-9)
      }
    }
  }
  const upgradedStatAtLevel = [0, 1, 2, 0, 1]
  const expectedRanges = {
    flame: [9, 9.9, 27, 29.7], ice: [18, 19.5, 51.75, 56.0625],
    rocket: [16.5, 17.7, 49.5, 53.1], tesla: [18, 19.2, 54, 57.6]
  }
  for (const kind of kinds) {
    const byLevel = Array.from({ length: 6 }, (_, n) => playerStats(kind, n))
    const [base, upgraded, baseReach, upgradedReach] = expectedRanges[kind]
    assert.equal(byLevel[0].range, base)
    assert.equal(byLevel[3].range, upgraded)
    assert.equal(bossStats(kind, 0).reach, baseReach)
    assert(Math.abs(bossStats(kind, 3).reach - upgradedReach) < 1e-9)
    for (const [previousLevel, upgradedStat] of upgradedStatAtLevel.entries()) {
      const previous = byLevel[previousLevel].bars
      const next = byLevel[previousLevel + 1].bars
      assert.deepEqual(next, previous.map((bars, i) => bars + Number(i === upgradedStat)))
      assert(next.every(bars => bars <= statRailSegments))
    }
    for (const [level, player] of byLevel.entries()) {
      const armor = bossStats(kind, level)
      assert(Math.abs(armor.cooldown / weapons[kind].bossCooldown - player.cooldown / byLevel[0].cooldown) < 1e-9)
      assert(Math.abs(armor.reach / weapons[kind].reach - player.range / byLevel[0].range) < 1e-9)
    }
    assert(byLevel[1].burstDamage > byLevel[0].burstDamage)
    assert(byLevel[2].fireRate > byLevel[1].fireRate)
    assert(byLevel[3].range > byLevel[2].range)
    assert(byLevel[4].burstDamage > byLevel[3].burstDamage)
    assert(byLevel[5].fireRate > byLevel[4].fireRate)
    const throughput = (byLevel[5].burstDamage / byLevel[5].cooldown) / (byLevel[0].burstDamage / byLevel[0].cooldown)
    assert(throughput > 1.24 && throughput < 1.25)
  }
  assert.equal(purchaseUpgrade(newProfile(), 'ice', 0), undefined)
  const fenceTarget = arenaPoint(0, 0.1, -24)
  const [{ shape: normal }] = basicFields('rocket', spawn, fenceTarget)
  assert(normal.kind === 'disk')
  assert.equal(normal.radius, 5.5)
  assert(contains(normal, fenceTarget))
  assert(distanceXZ(center, normal.at) + normal.radius <= 24.4 + 1e-9)

  for (const ultimate of [false, true]) {
    const [impact, lingering] = basicFields('ice', spawn, fenceTarget, undefined, ultimate)
    assert(impact.shape.kind === 'disk')
    const areaRatio = (impact.shape.radius / normal.radius) ** 2
    assert(Math.abs(areaRatio - (ultimate ? 2 : 1)) < 1e-9)
    assert.deepEqual(impact.shape, lingering.shape)
    assert(distanceXZ(center, impact.shape.at) + impact.shape.radius <= 24.4 + 1e-9)
    assert(contains(impact.shape, fenceTarget))
    assert.equal(impact.freezing, ultimate)

    const voltTarget = arenaPoint(0, 0.1, -10)
    const [{ shape: lane }] = basicFields('tesla', center, voltTarget, undefined, ultimate)
    assert(lane.kind === 'line' && lane.solid)
    assert.equal(lane.width, ultimate ? 6 : 4)
    assert.equal(distanceXZ(voltTarget, lane.end), ultimate ? 8 : 5)
    const [{ shape: edgeLane }] = basicFields('tesla', arenaPoint(-7, 1, -7), fenceTarget, undefined, ultimate)
    assert(edgeLane.kind === 'line')
    assert(contains(edgeLane, fenceTarget))
    assert(distanceXZ(center, edgeLane.end) <= 24.4 + 1e-9)
  }

  const first = basicFields('rocket', spawn, fenceTarget, undefined, true, () => 0.1)
  const second = basicFields('rocket', spawn, fenceTarget, undefined, true, () => 0.9)
  assert.notDeepEqual(first.slice(1), second.slice(1))
  for (const distance of [0, 5.4, 5.41, 12, 18.9, 24.4]) {
    const target = arenaPoint(0, 0.1, -distance)
    for (const random of [0, 0.2, 0.6, 0.9999]) {
      const fields = basicFields('rocket', spawn, target, undefined, true, () => random)
      assert.equal(fields.length, 3)
      assert(Math.abs(fields[1].delay - fields[0].delay - 0.16) < 1e-9)
      assert(Math.abs(fields[2].delay - fields[1].delay - 0.16) < 1e-9)
      const circles = fields.map(({ shape }) => {
        assert(shape.kind === 'disk')
        assert.equal(shape.radius, normal.radius)
        return shape
      })
      assert.deepEqual(circles[0].at, ground(target))
      for (let i = 1; i < circles.length; i++) {
        const { at, radius } = circles[i]
        assert(distanceXZ(center, at) + radius <= 24.4 + 1e-9)
        for (const neighbor of circles.slice(0, i)) {
          const gap = distanceXZ(at, neighbor.at) - radius - neighbor.radius
          assert(gap >= 1.25 - 1e-9)
        }
      }
    }
  }
}

function assertPickupFloor(at: typeof spawn) {
  assert(distanceXZ(center, at) <= 24 + 1e-9, 'pickup has clearance inside the plated ring')
  assert(at.z <= center.z + 18.75 + 1e-9, 'pickup clears the boss gate')
}

function checkBattle() {
  const stand = new WardenMotion()
  let target: Hover | undefined
  let settlements = 0
  let hiddenAfterShot = 0
  let attackAnimations = 0
  let knockbacks = 0
  const pickups: number[] = []
  const vialPickups: NonNullable<Battle['vial']>[] = []
  const launches: MissileFlight[] = []
  const impacts: Parameters<BattleEffects['missileImpact']>[] = []
  const stoppedCasts: number[] = []
  let recycledWarnings = 0
  let streamTarget: Hover | undefined
  const voltSamples: { ultimate: boolean; cast?: number }[] = []
  let wardenVoltEnd: typeof spawn | undefined
  const flameSamples: { from: typeof spawn; to: typeof spawn; hold: number; ultimate: boolean; cast?: number; length?: number }[] = []
  const burns: number[] = []
  const playerHitEffects: ('flame' | 'tesla' | 'clear')[] = []
  const iceFlights: boolean[] = []
  const iceImpacts: { mode: string; at: typeof spawn; radius?: number }[] = []
  const cues: { name: string; pitch?: number; global?: boolean }[] = []
  const fx = {
    voltStrike(_from: typeof spawn, to: typeof spawn, ultimate: boolean, cast?: number) {
      voltSamples.push({ ultimate, cast })
      if (cast !== undefined) wardenVoltEnd = to
    },
    flameJet(from: typeof spawn, to: typeof spawn, ultimate: boolean, hold: number, cast?: number, length?: number) { flameSamples.push({ from, to, hold, ultimate, cast, length }) },
    igniteWarden(seconds: number) { burns.push(seconds) },
    cryoLaunch(_id: number, _flight: MissileFlight, ultimate: boolean) { iceFlights.push(ultimate) },
    cryoImpact(...[, at, mode, , , radius]: Parameters<BattleEffects['cryoImpact']>) { iceImpacts.push({ mode, at, radius }) },
    missileLaunch(_id: number, f: MissileFlight) { launches.push(f) },
    missileImpact(...impact: Parameters<BattleEffects['missileImpact']>) { impacts.push(impact) }, acquireWarning: () => ({}),
    recycleWarning() { recycledWarnings++ }, ground() {},
    clear() { playerHitEffects.push('clear') },
    stopCast(cast: number) { stoppedCasts.push(cast) },
    playerHit(weapon: 'flame' | 'tesla') { playerHitEffects.push(weapon) },
    sound(name: string, _at: typeof spawn, _volume?: number, global?: boolean, _cast?: number, pitch?: number) { cues.push({ name, pitch, global }) },
    sparks() {} } as unknown as BattleEffects
  const levels = { flame: 5, ice: 5, rocket: 5, tesla: 5 }
  const b = new Battle({
    fx, aim: { get hover() { return streamTarget }, update: () => target, clear: () => { target = undefined }, hideGuide: () => { hiddenAfterShot++ } },
    findWarden: () => stand, onWardenReady() {},
    onPlayerFire() { attackAnimations++ },
    onPlayerKnockback() { knockbacks++ },
    setModal() {}, project: () => ({ x: 0.5, y: 0.5 }), equip() {}, holster() {}, returnToSpawn() {}, dodge() {},
    muzzle: () => arenaPoint(0, 3, -4),
    onCoinPicked(_coin, count) { pickups.push(count) }, onVialPicked(vial) { vialPickups.push(vial) },
    onFinish() { settlements++ }
  }, () => levels)
  // Drive the full encounter clock without waiting on real time or taking AI damage.
  const run = b as unknown as {
    beginFight(stage: Stage): void; runWarden(dt: number): void
    damageBoss(n: number, at: typeof spawn, hit?: { pose?: 'Frozen'; direct?: boolean; playReaction?: boolean }): void
    updateJobs(): void; fire(w: Weapon, aim: Hover): void; updateProjectiles(dt: number): void
    clearAttacks(): void; updateHazards(): void; damagePlayer(weapon: Weapon, freezing?: boolean): boolean; finish(won: boolean, cause: string): void
    cast(side: 'L' | 'R', weapon: Weapon, target: typeof spawn): void
    attackAt: number
    readyByWeapon: Record<Weapon, number>
    wardenShots: Record<Weapon, number>
    chargedWeapon?: Weapon
    exposedWeakPoint?: Battle['weakPoint']
    player: typeof spawn
    protectUntil: number
    hazards: { type: Weapon; at: number; duration: number; shape: Parameters<BattleEffects['ground']>[1] }[]
  }
  const runWarden = run.runWarden.bind(b)
  run.runWarden = () => {}
  const advance = (n: number, at = spawn) => { for (let i = 0; i < n * 20; i++) b.update(0.05, at) }
  const collectVial = (weapon: Weapon) => {
    const vial = b.vial
    assert(vial)
    assert.equal(vial.weapon, weapon)
    assert.equal(b.ultimateReady, false)
    const countBeforePickup = vialPickups.length
    const cueCount = cues.filter(cue => cue.name === 'pickup-vial').length
    advance(0.05, vial.at)
    assert.deepEqual(vialPickups.slice(countBeforePickup), [vial])
    assert.equal(cues.filter(cue => cue.name === 'pickup-vial').length, cueCount + 1)
    assert.equal(b.vial, undefined)
    assert.equal(b.ultimateReady, true)
    assert.equal(b.fireCooldown, 0)
  }
  advance(2.5)
  assert.equal(b.phase, 'INTRO')
  b.equip(0)
  advance(5)
  assert.deepEqual(b.cards, [])
  assert.equal(b.selecting, false)
  b.continueIntro()
  assert.equal(b.selecting, true)
  assert.equal(b.hearts, 5)
  const introDeal = b.cards
  b.continueIntro()
  assert.equal(b.cards, introDeal)
  advance(360)
  assert.equal(cues.filter(cue => cue.name === 'card-flick').length, 3)
  assert.equal(cues.filter(cue => cue.name === 'card-land').length, 3)
  b.loadout = { player: 'flame', L: 'ice', R: 'rocket' }
  run.beginFight(1)
  const activeCoin = () => {
    assert(b.coin)
    return b.coin
  }
  advance(0.05)
  const firstCoin = activeCoin()
  assert.equal(firstCoin.id, 0)
  assertPickupFloor(firstCoin.at)
  advance(0.05, firstCoin.at)
  assert.equal(b.coin, undefined)
  assert.deepEqual(pickups, [1])
  assert.equal(cues.filter(cue => cue.name === 'pickup-coin').length, 1)
  advance(coinRespawnSeconds - 0.1)
  assert.equal(b.coin, undefined)
  advance(0.15)
  const secondCoin = activeCoin()
  assert.equal(secondCoin.id, 1)
  assertPickupFloor(secondCoin.at)
  assert.notDeepEqual(secondCoin.at, firstCoin.at)
  advance(100.85 - coinRespawnSeconds)
  assert.equal(b.coin, secondCoin)
  assert(run.damagePlayer('rocket'))
  assert.equal(b.hp, 100)
  run.damageBoss(19, stand.chest)
  assert.deepEqual([b.phase, b.hp], ['FIGHT_1', 81])
  const firstArmorBreakCue = cues.length
  run.damageBoss(1, stand.chest)
  assert.deepEqual([b.phase, b.hp, wardenHeartHalves(b.hp), settlements], ['REFORGE', 80, 8, 0])
  advance(200)
  assert.deepEqual([b.phase, b.stage], ['SELECT_2', 2])
  assert.deepEqual(cues.slice(firstArmorBreakCue).filter(cue => cue.global && cue.name.startsWith('warden-')).map(cue => cue.name),
    ['warden-break', 'warden-armor-drop', 'warden-armor-drop'])
  const equipNext = (stage: 2 | 3, hearts: number) => {
    assert.equal(b.hearts, hearts)
    const firstCue = cues.length
    b.equip(0)
    assert(!cues.slice(firstCue).some(cue => cue.name === 'warden-armor-equip'))
    const expected = `FIGHT_${stage}`
    for (let i = 0; i < 200 && b.phase !== expected; i++) advance(0.05)
    assert.equal(b.phase, expected)
    assert.equal(b.hearts, hearts)
    assert.deepEqual(cues.slice(firstCue).filter(cue => cue.name === 'warden-armor-equip'), [
      { name: 'warden-armor-equip', global: true, pitch: 1 },
      { name: 'warden-armor-equip', global: true, pitch: 0.95 }
    ])
  }
  equipNext(2, 4)
  advance(0.1, secondCoin.at)
  assert.equal(b.coin, undefined)
  assert.deepEqual(pickups, [1, 2])
  advance(63.9)
  assert(run.damagePlayer('rocket'))
  run.damageBoss(39, stand.chest)
  assert.deepEqual([b.phase, b.hp], ['FIGHT_2', 41])
  run.damageBoss(1, stand.chest)
  assert.deepEqual([b.phase, b.hp, wardenHeartHalves(b.hp), settlements], ['REFORGE_3', 40, 4, 0])
  advance(200)
  assert.deepEqual([b.phase, b.stage], ['SELECT_3', 3])
  equipNext(3, 3)
  assert.equal(b.hp, 40)
  advance(50)
  assert.equal(b.hearts, 3)
  run.damageBoss(39, stand.chest)
  assert.deepEqual([b.phase, b.hp], ['FIGHT_3', 1])
  const finalBreakCue = cues.length
  run.damageBoss(3, stand.chest)
  assert.deepEqual([b.phase, b.hp, wardenHeartHalves(b.hp)], ['RESULT', 0, 0])
  assert(!cues.slice(finalBreakCue).some(cue => cue.name === 'warden-collapse'))
  advance(6)
  assert.equal(b.result?.won, true)
  assert.equal(b.result?.phase, 3)
  assert.equal(b.stage, 3)
  assert.deepEqual(b.result?.rewards, { ...reward(2, 2, 215_000), hits: 2 })
  assert.equal(settlements, 1)
  assert.deepEqual(cues.slice(finalBreakCue).filter(cue => cue.global && cue.name.startsWith('warden-')).map(cue => cue.name),
    ['warden-break', 'warden-collapse'])
  b.rematch()
  advance(8)
  assert.equal(b.result, undefined)
  assert.equal(b.coin, undefined)
  assert.equal(b.collectedCoins, 0)
  assert.equal(b.hp, 100)
  assert.equal(b.hearts, 5)
  assert.equal(b.stage, 1)

  let previousWindup = Infinity
  let previousCooldown = Infinity
  for (const stage of [1, 2, 3] as const) {
    run.clearAttacks()
    b.loadout = { player: 'flame', L: 'ice', R: 'rocket' }
    run.beginFight(stage)
    run.cast('L', 'ice', spawn)
    const windup = run.hazards[0].at - b.now
    const cooldown = run.readyByWeapon.ice - b.now
    assert(windup < previousWindup)
    assert(cooldown < previousCooldown)
    previousWindup = windup
    previousCooldown = cooldown
  }
  run.clearAttacks()

  const hitAccentsAt = cues.length
  for (const weapon of kinds) {
    const shot = { status: 'ready' as const, at: stand.chest, source: spawn }
    b.phase = 'FIGHT_1'
    b.hp = wardenMaxHp
    b.loadout = { player: weapon, L: 'ice', R: 'rocket' }
    run.beginFight(1)
    target = shot
    const hiddenBefore = hiddenAfterShot
    const animationsBefore = attackAnimations
    const shotCuesBefore = cues.length
    run.fire(weapon, { ...shot, status: 'blocked' })
    run.fire(weapon, shot)
    run.fire(weapon, shot)
    assert.equal(attackAnimations, animationsBefore + 1)
    assert.deepEqual(cues.slice(shotCuesBefore).filter(cue => cue.name.startsWith('fire-')), [
      { name: 'fire-' + weapon, global: true, pitch: undefined }
    ])
    assert.equal(hiddenAfterShot, hiddenBefore + 1)
    const cooldown = playerStats(weapon, 5).cooldown
    assert(Math.abs(b.fireCooldown - cooldown) < 0.00001)
    assert.equal(aimGuideVisible(cooldown, b.fireCooldown), false)
    assert.equal(aimGuideVisible(cooldown, cooldown - 0.99), false)
    assert.equal(aimGuideVisible(cooldown, cooldown - 1), true)
    // Simulate actual projectile and burst callbacks from the accepted shot.
    for (let i = 0; i < 30; i++) {
      b.now += 0.05
      run.updateJobs()
      run.updateProjectiles(0.05)
    }
    assert.equal(hiddenAfterShot, hiddenBefore + 1)
    assert.equal(attackAnimations, animationsBefore + 1)
    assert.equal(aimGuideVisible(cooldown, b.fireCooldown), true)
    assert(b.hp < wardenMaxHp, weapon + ' should deal damage through its firing path')
    const expectedFlash = { flame: redBodyPulse, ice: 'ice', rocket: redBodyPulse, tesla: 'volt' }
    assert.equal(b.flashTint, expectedFlash[weapon])
    assert(cues.slice(shotCuesBefore).some(cue => cue.name === 'warden-hit-crack' && cue.global))
    assert.deepEqual(cues.slice(shotCuesBefore).filter(cue => cue.name.startsWith('impact-')), [
      { name: 'impact-' + weapon, global: true, pitch: undefined }
    ])
  }
  assert(cues.slice(hitAccentsAt).some(cue => cue.name === 'warden-iron-glance' && cue.pitch === 1.10))

  run.clearAttacks()
  b.loadout = { player: 'flame', L: 'ice', R: 'rocket' }
  run.beginFight(1)
  const flameShot: Hover = { status: 'ready', at: stand.chest, source: spawn }
  streamTarget = flameShot
  target = undefined
  for (const ultimate of [false, false, true, false]) {
    if (ultimate) collectVial('flame')
    b.hp = wardenMaxHp
    const first = flameSamples.length, burnCount = burns.length, hp = b.hp
    const firstCue = cues.length
    run.fire('flame', flameShot)
    assert.equal(b.flashTint, redBodyPulse)
    run.fire('flame', flameShot)
    advance(1.4)
    const hitFlares = Array(flameTickCount(ultimate)).fill(flameHitFlareSeconds)
    assert.deepEqual(burns.slice(burnCount), hitFlares)
    advance(0.1)
    assert.deepEqual(burns.slice(burnCount), ultimate ? [...hitFlares, flameBurnSeconds] : hitFlares)
    assert.deepEqual(flameSamples.slice(first).map(sample => sample.ultimate), Array(flameTickCount(ultimate)).fill(ultimate))
    assert.deepEqual(cues.slice(firstCue).filter(cue => cue.global && cue.name.startsWith('impact-flame')).map(cue => cue.name),
      [ultimate ? 'impact-flame-ultimate' : 'impact-flame'])
    assert(flameSamples.slice(first).every(sample => sample.length === playerStats('flame', levels.flame).range))
    const beforeBurn = b.hp
    advance(2.1)
    assert.equal(b.hp < beforeBurn, ultimate)
    assert(Math.abs(hp - b.hp - playerStats('flame', levels.flame).burstDamage * (ultimate ? 2 : 1)) < 1e-6)
    advance(3)
  }
  streamTarget = undefined

  run.clearAttacks()
  run.beginFight(1)
  b.loadout = { player: 'tesla', L: 'ice', R: 'rocket' }
  b.hp = wardenMaxHp
  streamTarget = flameShot
  const burnsBeforeVolt = burns.length
  for (const ultimate of [false, false, true, false]) {
    if (ultimate) collectVial('tesla')
    b.hp = wardenMaxHp
    const before = voltSamples.length, hp = b.hp
    const firstCue = cues.length
    run.fire('tesla', flameShot)
    run.fire('tesla', flameShot)
    advance(5)
    assert.deepEqual(voltSamples.slice(before), Array(4).fill({ ultimate, cast: undefined }))
    assert.deepEqual(cues.slice(firstCue).filter(cue => cue.global && cue.name.startsWith('fire-')).map(cue => cue.name), ['fire-tesla'])
    assert.deepEqual(cues.slice(firstCue).filter(cue => cue.global && cue.name.startsWith('impact-tesla')).map(cue => cue.name),
      [ultimate ? 'impact-tesla-ultimate' : 'impact-tesla'])
    assert.equal(b.flashTint, 'volt')
    assert(Math.abs(hp - b.hp - playerStats('tesla', levels.tesla).burstDamage * (ultimate ? 2 : 1)) < 1e-6)
  }
  assert.equal(burns.length, burnsBeforeVolt)
  streamTarget = undefined
  run.clearAttacks()
  b.loadout = { player: 'ice', L: 'tesla', R: 'rocket' }
  run.beginFight(2)
  const targetPoint = arenaPoint(0, 0.1, -6)
  for (const ultimate of [false, false, true, false]) {
    const before = voltSamples.length
    const firstCue = cues.length
    const heartsBefore = b.hearts
    run.cast('L', 'tesla', targetPoint)
    assert.equal(run.hazards.length, 1)
    const [{ shape }] = run.hazards
    assert(shape.kind === 'line' && shape.solid)
    assert.equal(shape.width, ultimate ? 6 : 4)
    assert(Math.abs(distanceXZ(shape.end, targetPoint) - (ultimate ? 8 : 5)) < 1e-9)
    assert(contains(shape, targetPoint))
    advance(4, ultimate ? targetPoint : spawn)
    assert(wardenVoltEnd)
    assert.deepEqual(ground(wardenVoltEnd), shape.end)
    assert.equal(voltSamples.length, before + 1)
    assert.equal(voltSamples[before].ultimate, ultimate)
    assert(voltSamples[before].cast !== undefined)
    assert(!cues.slice(firstCue).some(cue => cue.name === 'warn' || cue.name === 'warn-ultimate'))
    assert.equal(cues.slice(firstCue).filter(cue => cue.name === 'fire-tesla' && cue.global).length, 1)
    assert.equal(cues.slice(firstCue).filter(cue => cue.name === 'impact-tesla-ultimate' && cue.global).length, Number(ultimate))
    b.hearts = heartsBefore
  }
  const voltHitCue = cues.length
  const voltHitEffect = playerHitEffects.length
  const voltHitHearts = b.hearts
  run.cast('L', 'tesla', targetPoint)
  advance(4, targetPoint)
  assert.equal(b.hearts, voltHitHearts - 1)
  assert.deepEqual(playerHitEffects.slice(voltHitEffect), ['tesla'])
  assert.equal(cues.slice(voltHitCue).filter(cue => cue.name === 'impact-tesla' && cue.global).length, 1)

  // A normal miss still counts toward a vial. Only a landed charged shot freezes the Warden.
  run.clearAttacks()
  b.loadout = { player: 'ice', L: 'flame', R: 'rocket' }
  run.beginFight(1)
  target = undefined
  iceFlights.length = iceImpacts.length = 0
  const iceShot = (miss = false) => {
    const aim = { status: 'ready' as const, at: miss ? arenaPoint(-4, 2, -16) : stand.chest, source: spawn }
    run.fire('ice', aim)
    run.fire('ice', aim)
    run.updateProjectiles(0.85)
  }
  for (const [i, miss] of [true, false, false, false, false, true, false].entries()) {
    const ultimate = i === 2 || i === 5
    if (ultimate) collectVial('ice')
    b.hp = wardenMaxHp
    b.now += b.cooldown + 0.01
    const firstCue = cues.length
    iceShot(miss)
    advance(0.05)
    const expectedDamage = miss ? 0 : playerStats('ice', levels.ice).burstDamage * (ultimate ? 2 : 1)
    assert(Math.abs(wardenMaxHp - b.hp - expectedDamage) < 1e-6)
    assert.equal(iceFlights[i], ultimate)
    assert.equal(iceImpacts[i].mode, miss ? 'miss' : ultimate ? 'freeze' : 'body')
    assert.equal(iceImpacts[i].radius, undefined)
    assert.deepEqual(cues.slice(firstCue).filter(cue => cue.global && cue.name.startsWith('impact-ice')).map(cue => cue.name),
      [ultimate ? 'impact-ice-ultimate' : 'impact-ice'])
    assert.equal(b.flash > 0, !miss)
    if (i === 2) {
      const frame = stand.frame()
      assert(frame.clip.startsWith('Robot_Frozen'))
      assert(Math.abs(frame.duration / frame.speed - 2) < 1e-8)
      const origin = { ...stand.basePosition }
      b.now += 1.94
      runWarden(0.05)
      assert.deepEqual(stand.basePosition, origin)
      assert.equal(stand.frame().animation, frame.animation)
      b.now += 0.02
      runWarden(0.05)
      assert.notEqual(stand.frame().animation, frame.animation)
      stand.resetPosition()
    }
  }
  assert.equal(iceFlights.length, 7)
  run.beginFight(2)
  iceShot()
  assert.equal(iceFlights[7], false)

  // Cooldown rejections and extra shots while a vial is on the floor cannot earn a second vial.
  run.clearAttacks()
  b.loadout = { player: 'rocket', L: 'flame', R: 'ice' }
  run.beginFight(1)
  target = undefined
  const shot = { status: 'ready' as const, at: stand.chest, source: spawn }
  let firstVial = b.vial
  for (const [index, expected] of [1, 1, 1, 1, 3, 1, 1].entries()) {
    const salvo = expected === 3
    if (salvo) {
      assert(b.fireCooldown > 0)
      collectVial('rocket')
    }
    assert.equal(b.rocketUltimate, salvo)
    b.hp = wardenMaxHp
    const before = b.hp
    const firstLaunch = launches.length, firstHit = impacts.length
    const firstCue = cues.length
    run.fire('rocket', shot)
    run.fire('rocket', shot)
    assert.equal(cues.slice(firstCue).filter(cue => cue.name.startsWith('impact-')).length, 0)
    if (salvo) {
      advance(0.4)
      stand.step(arenaPoint(-12, 0, 0), 7)
      advance(1.6)
    } else advance(2)
    if (index === 1) {
      firstVial = b.vial
      assert.equal(firstVial?.weapon, 'rocket')
    }
    if (index === 2 || index === 3) assert.equal(b.vial, firstVial)
    if (index === 0 || index === 4 || index === 5) assert.equal(b.vial, undefined)
    if (index === 6) {
      assert.equal(b.vial?.weapon, 'rocket')
      assert.notEqual(b.vial, firstVial)
    }
    assert.equal(b.ultimateReady, false)
    const fired = launches.slice(firstLaunch)
    assert.equal(fired.length, expected)
    assert.deepEqual(cues.slice(firstCue).filter(cue => cue.name.startsWith('fire-rocket')), Array(expected).fill({
      name: salvo ? 'fire-rocket-ultimate' : 'fire-rocket', global: true, pitch: undefined
    }))
    assert.equal(impacts.length - firstHit, expected)
    assert.deepEqual(cues.slice(firstCue).filter(cue => cue.name.startsWith('impact-')).map(cue => cue.name),
      salvo ? Array(3).fill('impact-rocket-ultimate') : ['impact-rocket'])
    assert.deepEqual(fired.map(f => f.lane), salvo ? [-1, 0, 1] : [undefined])
    if (salvo) {
      assert.deepEqual(fired.map(f => f.targetPart), salvoTargets)
      for (const [i, f] of fired.entries()) {
        const [, contact, , , lane, , , bodyImpact] = impacts[firstHit + i]
        assert.equal(lane, f.lane)
        assert.equal(bodyImpact, true)
        assert(contact.y > stand.basePosition.y + 5)
        assert(contact.x < f.to.x - 5)
        assert(missilePoint(f, 0.5).y > Math.max(f.from.y, f.to.y) + 5)
        assert(missilePoint(f, 0.95).y > f.to.y)
      }
      stand.resetPosition()
    }
    assert(Math.abs(before - b.hp - playerStats('rocket', levels.rocket).burstDamage * (salvo ? 2 : 1)) < 1e-6)
    if (index !== 3) advance(6)
  }
  run.beginFight(1)
  b.hp = wardenMaxHp
  const missCue = cues.length
  const missBlast = impacts.length
  run.fire('rocket', { ...shot, at: stand.chest })
  stand.step(arenaPoint(-17, 0, 0), 16)
  advance(2)
  assert.equal(b.hp, wardenMaxHp)
  assert.equal(impacts.length, missBlast + 1)
  assert.equal(cues.slice(missCue).filter(cue => cue.name.startsWith('impact-')).length, 0)
  stand.resetPosition()
  run.beginFight(2)
  assert.equal(b.rocketUltimate, false)
  assert.equal(b.vial, undefined)
  // Player movement alone never cancels a rocket or moves its original marker.
  const bossTarget = arenaPoint(0, 0.1, -6)
  const castAccentsAt = cues.length
  for (const [index, expected] of [1, 1, 3, 1].entries()) {
    const firstCue = cues.length
    run.cast('R', 'rocket', bossTarget)
    const ultimate = expected === 3
    assert.equal(run.hazards.length, expected)
    const circles = run.hazards.map(({ shape }) => {
      assert(shape.kind === 'disk')
      assert.equal(shape.radius, 5.5)
      return shape
    })
    assert.deepEqual(circles[0].at, ground(bossTarget))
    const firstLaunch = launches.length, firstImpact = impacts.length
    const heartsBefore = b.hearts
    const edgeOfSalvo = point(bossTarget.x + 5.25, bossTarget.y, bossTarget.z)
    const shouldHit = index === 0 || ultimate
    if (index === 1) {
      const windupPose = stand.frame()
      advance(0.1, bossTarget)
      advance(0.1, spawn)
      runWarden(0.1)
      assert.deepEqual(run.hazards.map(hazard => hazard.shape), circles)
      assert.deepEqual(stand.basePosition, windupPose.position)
      assert.deepEqual(stand.frame().rotation, windupPose.rotation)
      assert.equal(stand.frame().clip, windupPose.clip)
    }
    advance(4, ultimate ? edgeOfSalvo : shouldHit ? bossTarget : spawn)
    const attackCues = cues.slice(firstCue)
    assert.deepEqual(attackCues.filter(cue => cue.name.startsWith('fire-rocket')), Array(expected).fill({
      name: ultimate ? 'fire-rocket-ultimate' : 'fire-rocket', global: true, pitch: undefined
    }))
    assert.deepEqual(
      attackCues.filter(cue => cue.global && cue.name.startsWith('impact-rocket')).map(cue => cue.name),
      ultimate ? Array(3).fill('impact-rocket-ultimate') : shouldHit ? ['impact-rocket'] : []
    )
    const fired = launches.slice(firstLaunch)
    assert.deepEqual(fired.map(flight => flight.to), circles.map(shape => shape.at))
    for (const flight of fired) {
      assert.equal(flight.lane, undefined)
      assert.equal(flight.trajectory, ultimate ? 'lob' : 'arc')
      const midpoint = missilePoint(flight, 0.5)
      const normalArc = projectilePoint(flight.from, flight.to, 0.5)
      if (ultimate) {
        assert(flight.duration > 0.8)
        assert(midpoint.y > Math.max(normalArc.y + 1, flight.from.y))
        assert.equal(distanceXZ(midpoint, normalArc), 0)
        const landing = missilePoint(flight, 1)
        assert.equal(distanceXZ(landing, flight.to), 0)
        assert(Math.abs(landing.y - flight.to.y) < 1e-9)
      } else assert.deepEqual(midpoint, normalArc)
    }
    const landed = impacts.slice(firstImpact)
    assert.equal(landed.length, expected)
    for (const shape of circles) {
      assert.equal(landed.filter(([, at, sharedBlast, , , radius]) =>
        !sharedBlast && distanceXZ(at, shape.at) === 0 && radius === shape.radius
      ).length, 1)
    }
    assert.equal(b.hearts, heartsBefore - Number(shouldHit))
    b.hearts = heartsBefore
  }
  const castAccents = cues.slice(castAccentsAt).filter(cue => cue.name === 'warden-iron-glance')
  assert.equal(castAccents.filter(cue => cue.pitch === 0.92).length, 2)
  assert(castAccents.some(cue => cue.pitch === 0.98))

  // A direct hit ends a winding-up or released salvo and reacts in the same update.
  for (const released of [false, true]) {
    run.clearAttacks()
    stand.resetPosition()
    stand.receive('ice', 'rocket')
    b.loadout = { player: 'tesla', L: 'ice', R: 'rocket' }
    b.hp = wardenMaxHp
    run.beginFight(2)
    run.wardenShots.rocket = 2
    const launchesBefore = launches.length, impactsBefore = impacts.length
    const stopsBefore = stoppedCasts.length, heartsBefore = b.hearts
    run.cast('R', 'rocket', bossTarget)
    advance(released ? 1.55 : 0.15, bossTarget)
    assert.equal(run.hazards.length, 3)
    assert.equal(launches.length - launchesBefore, Number(released))
    run.damageBoss(1, stand.chest, { direct: false, playReaction: false })
    assert.equal(run.hazards.length, 3, 'burn damage leaves the salvo active')
    const hpBeforeHit = b.hp
    const recycledBeforeHit = recycledWarnings
    run.fire('tesla', { status: 'ready', at: stand.chest, source: spawn })
    assert(b.hp < hpBeforeHit)
    assert(stand.frame().clip.startsWith('Robot_Got_Hit'))
    assert.equal(stand.frame().elapsed, 0)
    assert.equal(run.hazards.length, 0)
    assert.equal(stoppedCasts.length, stopsBefore + 1)
    assert.equal(recycledWarnings, recycledBeforeHit + 3)
    advance(4, bossTarget)
    assert.equal(b.hearts, heartsBefore)
    assert.equal(launches.length - launchesBefore, Number(released), 'no further missiles launch')
    assert.equal(impacts.length, impactsBefore, 'the cancelled salvo causes no impacts')
  }

  run.clearAttacks()
  stand.resetPosition()
  stand.receive('flame', 'ice')
  b.loadout = { player: 'rocket', L: 'flame', R: 'ice' }
  b.hp = wardenMaxHp
  run.beginFight(1)
  const flameTarget = arenaPoint(0, 0.1, -13)
  const offToTheSide = arenaPoint(11, 0.1, -4)
  let normalLength = 0, normalWidth = 0
  for (const [index, ultimate] of [false, false, true, false].entries()) {
    const firstCue = cues.length
    const heartsBefore = b.hearts
    const warnings: Parameters<BattleEffects['ground']>[1][] = []
    fx.ground = (_sprite, shape) => { warnings.push(shape) }
    run.cast('L', 'flame', flameTarget)
    assert.equal(run.hazards.length, 1)
    const [{ shape, at }] = run.hazards
    assert(shape.kind === 'cone')
    const length = distanceXZ(shape.at, shape.end)
    if (ultimate) {
      assert(length > normalLength)
      assert(shape.width > normalWidth)
    } else {
      normalLength = length
      normalWidth = shape.width
    }
    const first = flameSamples.length
    advance(at - b.now + 0.11, ultimate ? flameTarget : offToTheSide)
    assert.equal(stand.frame().speed, 0)
    const paused = stand.frame().elapsed
    advance(0.25, offToTheSide)
    assert.equal(stand.frame().elapsed, paused)
    const [sample] = flameSamples.slice(first)
    assert.equal(flameSamples.length, first + 1)
    assert(sample.cast !== undefined && sample.ultimate === ultimate)
    assert.deepEqual(ground(sample.from), shape.at)
    assert.deepEqual(ground(sample.to), shape.end)
    assert.equal(sample.hold, ultimate ? 1.44 : 0.8)
    assert.equal(cues.slice(firstCue).filter(cue => cue.name === 'impact-flame-ultimate' && cue.global).length, Number(ultimate))
    assert(warnings.length > 1 && warnings.every(warning => warning === shape))
    if (index === 3) {
      const stoppedBeforeFreeze = stoppedCasts.length
      run.damageBoss(1, stand.chest, { pose: 'Frozen' })
      assert(stand.frame().clip.startsWith('Robot_Frozen'))
      assert.equal(stand.frame().elapsed, 0)
      assert.equal(run.hazards.length, 0)
      assert.equal(stoppedCasts[stoppedBeforeFreeze], sample.cast)
      advance(4, flameTarget)
      assert(stand.frame().clip.startsWith('Robot_Frozen'), 'the interrupted flame animation never resumes')
      assert.equal(b.hearts, heartsBefore)
    } else advance(4, offToTheSide)
    assert(stand.frame().speed > 0)
    b.hearts = heartsBefore
  }

  // A released Cryocannon shot advances the Warden's cycle even on a miss.
  run.clearAttacks()
  run.beginFight(1)
  const cryoNormalRadius = 5.5
  const cryoUltimateRadius = cryoNormalRadius * Math.SQRT2
  const insideIceUltimate = point(bossTarget.x + cryoUltimateRadius - 0.01, bossTarget.y, bossTarget.z)
  const outsideIceUltimate = point(bossTarget.x + cryoUltimateRadius + 0.01, bossTarget.y, bossTarget.z)
  const iceStart = iceFlights.length
  for (let i = 0; i < 5; i++) {
    const firstCue = cues.length
    const firstImpact = iceImpacts.length
    run.cast('R', 'ice', bossTarget)
    const ultimate = i === 2
    assert(run.hazards.every(h => h.shape.kind === 'disk' && h.shape.radius === (ultimate ? cryoUltimateRadius : cryoNormalRadius)))
    const before = b.hearts
    const edge = ultimate ? outsideIceUltimate : insideIceUltimate
    advance(4, i === 0 ? bossTarget : edge)
    assert.deepEqual(iceImpacts.slice(firstImpact), [
      { mode: 'bloom', at: ground(bossTarget), radius: ultimate ? cryoUltimateRadius : cryoNormalRadius }
    ])
    if (i === 0) assert(b.hearts < before)
    else assert.equal(b.hearts, before)
    const attackCues = cues.slice(firstCue)
    assert.equal(attackCues.filter(cue => cue.name === 'fire-ice' && cue.global).length, 1)
    assert.deepEqual(attackCues.filter(cue => cue.global && cue.name.startsWith('impact-ice')).map(cue => cue.name),
      [ultimate ? 'impact-ice-ultimate' : 'impact-ice'])
    assert.equal(iceFlights[iceStart + i], i === 2)
    assert.equal(b.playerFreezeRemaining, 0)
    b.hearts = 3
  }
  run.cast('R', 'ice', bossTarget)
  const impactTime = run.hazards[0].at
  advance(impactTime - b.now, insideIceUltimate)
  assert.equal(iceFlights[iceStart + 5], true)
  assert.equal(b.hearts, 2)
  assert.equal(b.playerFreezeRemaining, cryoFreezeSeconds)
  // A hit on the boss does not undo a landed freeze.
  run.damageBoss(1, stand.chest)
  target = shot
  b.update(cryoFreezeSeconds - 0.01, bossTarget, true)
  assert(b.playerFreezeRemaining > 0)
  assert.equal(b.fireCooldown, 0)
  assert.equal(b.dodgeCooldown, 0)
  b.update(0.011, bossTarget, true)
  assert.equal(b.playerFreezeRemaining, 0)
  assert(b.fireCooldown > 0 && b.dodgeCooldown > 0)
  assert.equal(b.hearts, 2)
  b.hearts = 3

  // Each phase schedules one weapon and leaves the other arm's cooldown alone.
  Object.assign(levels, { flame: 5, ice: 0, rocket: 0, tesla: 0 })
  target = undefined
  for (const stage of [2, 3] as const) {
    run.clearAttacks()
    stand.resetPosition()
    stand.receive('flame', 'ice')
    b.loadout = { player: 'rocket', L: 'flame', R: 'ice' }
    run.beginFight(stage)
    b.now += 8
    const iceReadyAt = stage === 3 ? b.now + 5 : 0
    run.readyByWeapon.ice = iceReadyAt
    b.update(0.05, arenaPoint(0, 0.1, -13))

    const random = Math.random
    Math.random = () => 0
    try { runWarden(0.05) } finally { Math.random = random }

    const phaseScale = stage === 2 ? 0.82 : 0.66
    assert(Math.abs(run.readyByWeapon.flame - b.now - bossStats('flame', 5).cooldown * phaseScale) < 1e-9)
    assert.equal(run.readyByWeapon.ice, iceReadyAt)
    assert.deepEqual(run.hazards.map(h => h.type), ['flame'])
  }

  run.clearAttacks()
  run.beginFight(1)
  const aimAt = arenaPoint(0, 0.1, -10)
  const flameHitCue = cues.length
  const flameHitEffect = playerHitEffects.length
  run.cast('L', 'flame', aimAt)
  const [cone] = run.hazards
  assert(cone.shape.kind === 'cone')
  const windup = cone.at - b.now
  const releaseMuzzle = stand.socket('L', true, 'flame', windup)
  assert(distanceXZ(cone.shape.at, releaseMuzzle) < 1e-6)
  assert.equal(cone.shape.at.y, ground(releaseMuzzle).y)
  assert(distanceXZ(cone.shape.at, stand.socket('L')) > 2)
  const hitAt = point(aimAt.x, aimAt.y, aimAt.z)
  target = undefined
  b.update(windup + 0.02, hitAt)
  assert.equal(b.hearts, 2)
  run.updateHazards()
  assert.equal(b.hearts, 2)
  const flameCues = cues.slice(flameHitCue)
  assert.equal(flameCues.filter(cue => cue.name === 'fire-flame' && cue.global).length, 1)
  assert.equal(flameCues.filter(cue => cue.name === 'impact-flame' && cue.global).length, 1)
  assert.deepEqual(playerHitEffects.slice(flameHitEffect), ['flame'])

  run.clearAttacks()
  run.runWarden = runWarden
  stand.resetPosition()
  stand.receive('flame', 'rocket')
  b.loadout = { player: 'ice', L: 'flame', R: 'rocket' }
  run.beginFight(1)
  run.cast('R', 'rocket', arenaPoint(0, 0.1, -13))
  const waitingAt = arenaPoint(0, 0.1, -5.7)
  const heldPosition = stand.basePosition
  advance(2.5, waitingAt)
  assert.equal(stand.frame().renderer, 'Robot_Angry__flame_L__rocket_R')
  assert.deepEqual(stand.basePosition, heldPosition)
  const angryAnimation = stand.frame().animation
  const waitingCue = cues.length
  advance(0.25, waitingAt)
  assert.equal(stand.frame().animation, angryAnimation)
  advance(1.6, waitingAt)
  assert.equal(stand.frame().renderer, 'Robot_Idle__flame_L__rocket_R')
  assert.deepEqual(stand.basePosition, heldPosition)
  assert(!cues.slice(waitingCue).some(cue => cue.name === 'warden-stomp'))
  advance(0.05, arenaPoint(0, 0.1, -12))
  assert.equal(stand.frame().renderer, 'Robot_Chase_Run__flame_L__rocket_R')
  assert(distanceXZ(stand.basePosition, heldPosition) > 0)
  advance(0.15, arenaPoint(0, 0.1, -12))
  const steps = cues.slice(waitingCue).filter(cue => cue.name === 'warden-stomp')
  assert.equal(steps.length, 1)
  assert.equal(steps[0].global, true)
  run.runWarden = () => {}
  advance(2, arenaPoint(0, 0.1, -12))
  run.runWarden = runWarden
  const walkCues = cues.slice(waitingCue)
  const glances = walkCues.filter(cue => cue.name === 'warden-iron-glance' && cue.pitch === 0.87)
  assert(glances.length > 0 && glances.length < walkCues.filter(cue => cue.name === 'warden-stomp').length)

  // With its other weapon cooling down, the Warden backs up before the Flameburst cast.
  run.clearAttacks()
  stand.resetPosition()
  stand.receive('flame', 'rocket')
  run.beginFight(1)
  run.readyByWeapon.rocket = b.now + 10
  b.now += 2
  const closeToMuzzle = arenaPoint(0, 0.1, -5)
  b.update(0.1, closeToMuzzle)
  assert(stand.basePosition.z > center.z)
  assert.equal(run.hazards.length, 0)
  advance(1.6, closeToMuzzle)
  assert(run.hazards.some(h => h.shape.kind === 'cone' && h.shape.at.z > h.shape.end.z))

  // Cover both armor sides at Flameburst range and the far edge of the arena.
  for (const type of kinds) for (const side of ['L', 'R'] as const) {
    const other = type === 'flame' ? 'ice' : 'flame'
    stand.resetPosition()
    stand.receive(side === 'L' ? type : other, side === 'R' ? type : other)
    if (type !== 'flame') stand.step(arenaPoint(0, 0.1, 26), 19.7)
    const distance = type === 'flame' ? bossStats(type, 3).reach : 43.8
    const at = point(center.x, center.y + 0.1, stand.basePosition.z - distance)
    stand.attack(side, type, 1.21, at)
    const arm = side === 'L' ? 'Left' : 'Right'
    const attack = type === 'flame' ? 'Firebust_' + arm + '_Aim30' : arm + '_Attack_Aim46'
    assert(stand.frame().renderer.startsWith('Robot_' + attack + '__'))
    const release = stand.socket(side, true, type, 1.21)
    stand.advance(1.21)
    assert.deepEqual(stand.socket(side, true), release)
  }

  // Ground warnings reach full opacity, pulse, and clear as each weapon's strike ends.
  const warningPulseSeconds = 0.62
  const opacities = new Set<number>()
  const warnings = new Set<unknown>()
  fx.ground = (sprite, _shape, tint, alpha) => {
    assert.deepEqual(tint, [1, 0.015, 0.12])
    opacities.add(alpha)
    warnings.add(sprite)
  }
  fx.recycleWarning = sprite => { warnings.delete(sprite) }
  for (const weapon of kinds) for (const ultimate of [false, true]) {
    run.clearAttacks()
    run.wardenShots[weapon] = ultimate ? 2 : 0
    b.hp = b.maxHp
    b.hearts = 3
    run.player = point(center.x + 60, spawn.y, center.z)
    run.protectUntil = 0
    stand.receive(weapon, weapon === 'ice' ? 'rocket' : 'ice')
    b.now = Math.ceil(b.now / warningPulseSeconds) * warningPulseSeconds
    run.cast('L', weapon, bossTarget)
    opacities.clear()
    run.updateHazards()
    assert(opacities.has(1), weapon + ' warning must reach full opacity')
    for (let i = 0; i < 5; i++) {
      b.now += 0.07
      run.updateHazards()
    }
    assert(opacities.size > 1, weapon + ' warning must pulse')
    assert.equal(warnings.size, weapon === 'rocket' && ultimate ? 3 : 1)
    const lastWarning = weapon === 'rocket' ? run.hazards[run.hazards.length - 1] : run.hazards[0]
    const tail = weapon === 'flame' ? (ultimate ? 1.44 : 0.8) : weapon === 'tesla' ? (ultimate ? 0.42 : 0.25) : 0
    b.now = lastWarning.at + tail - 0.001
    run.updateHazards()
    assert(warnings.size > 0)
    b.now += 0.002
    run.updateHazards()
    assert.equal(warnings.size, 0, weapon + ' warning must clear on time')

    const { shape } = lastWarning
    run.player = shape.kind === 'disk' || shape.kind === 'ring' ? shape.at : Vector3.lerp(shape.at, shape.end, 0.5)
    assert(contains(shape, run.player))
    b.now += 0.01
    run.updateHazards()
    assert.equal(b.hearts, 3, weapon + ' must be safe to enter after its warning clears')
    if (weapon === 'ice') {
      b.now += 0.30
      run.updateHazards()
      assert.equal(b.hearts, 3, 'the Cryocannon aftereffect must not deal damage')
    }
  }

  // Completed ultimates can expose any armor zone. Normal attacks and hits elsewhere use standard damage.
  run.clearAttacks()
  run.runWarden = () => {}
  stand.resetPosition()
  stand.receive('ice', 'rocket')
  b.loadout = { player: 'flame', L: 'ice', R: 'rocket' }
  b.hp = wardenMaxHp
  b.hearts = 3
  run.beginFight(1)
  run.cast('L', 'ice', stand.chest)
  advance(4)
  assert.equal(b.weakPoint, undefined)
  assert.deepEqual(weakPointParts, ['torso', 'head', 'leftShoulder', 'rightShoulder', 'leftForearm', 'rightForearm'])
  const random = Math.random
  for (const [index, part] of weakPointParts.entries()) {
    run.clearAttacks()
    b.hp = wardenMaxHp
    run.wardenShots.ice = 2
    run.cast('L', 'ice', stand.chest)
    assert.equal(b.weakPoint, undefined)
    Math.random = () => (index + 0.5) / weakPointParts.length
    try {
      for (let tick = 0; tick < 70 && !b.weakPoint; tick++) advance(0.05)
    } finally {
      Math.random = random
    }
    const exposed = b.weakPoint
    assert.equal(exposed?.part, part)
    assert(exposed && Math.abs(exposed.until - b.now - 10) < 1e-8)
    const hit = stand.weakPointHitVolume(part)
    const opposite = weakPointParts.map(other => stand.weakPointHitVolume(other).center)
      .find(center => Math.hypot(center.x - hit.center.x, center.y - hit.center.y, center.z - hit.center.z) > hit.radius + 1)
    assert(opposite)
    run.damageBoss(6, opposite)
    assert.equal(b.hp, wardenMaxHp - 6)
    const moved = stand.weakPointHitVolume(part)
    run.damageBoss(6, { ...moved.center, y: moved.center.y + moved.radius + 0.4 })
    assert.equal(b.hp, wardenMaxHp - 18)
  }
  advance(9.95)
  assert(b.weakPoint)
  advance(0.10)
  assert.equal(b.weakPoint, undefined)

  for (const weapon of kinds) {
    run.clearAttacks()
    b.hp = wardenMaxHp
    b.loadout = { player: weapon, L: 'ice', R: 'rocket' }
    run.beginFight(1)
    const part = weapon === 'rocket' ? 'leftForearm' : 'torso'
    run.exposedWeakPoint = { part, until: b.now + 10 }
    run.chargedWeapon = weapon
    streamTarget = { status: 'ready', at: stand.weakPointHitVolume(part).center, source: spawn }
    const firstLaunch = launches.length
    run.fire(weapon, streamTarget)
    advance(4)
    const expected = 3 * playerStats(weapon, levels[weapon]).burstDamage
    assert(Math.abs(wardenMaxHp - b.hp - expected) < 1e-6, weapon + ' ultimate weak-point damage')
    if (weapon === 'rocket') {
      assert.deepEqual(launches.slice(firstLaunch).map(flight => flight.targetPart), ['leftShoulder', part, 'rightShoulder'])
    }
  }
  streamTarget = undefined

  run.finish(false, 'Test rematch')
  b.rematch()
  advance(2)
  b.loadout = { player: 'flame', L: 'ice', R: 'rocket' }
  run.beginFight(1)
  advance(speedRespawnSeconds - 0.1)
  assert.equal(b.powerUp, undefined)
  advance(0.15)
  const speed = b.powerUp
  assert(speed?.kind === 'speed')
  assertPickupFloor(speed.at)
  assert(distanceXZ(speed.at, activeCoin().at) >= 4)
  advance(0.05, speed.at)
  assert.equal(b.powerUp, undefined)
  assert.equal(b.speedBoostRemaining, 10)
  advance(speedBoostSeconds - 0.1)
  assert(b.speedBoostRemaining > 0)
  advance(0.15)
  assert.equal(b.speedBoostRemaining, 0)
  advance(speedRespawnSeconds - speedBoostSeconds - 0.15)
  assert.equal(b.powerUp, undefined)
  advance(0.15)
  assert.equal(b.powerUp?.kind, 'speed')

  // The repair appears once Normal health drops to its last heart.
  const beforeKnockback = knockbacks
  assert.equal(run.damagePlayer('rocket'), true)
  assert.equal(knockbacks, beforeKnockback + 1)
  assert.equal(run.damagePlayer('rocket'), false)
  assert.equal(knockbacks, beforeKnockback + 1)
  assert(Math.abs(b.playerRecoveryRemaining - playerKnockdownSeconds) < 1e-9)
  assert.equal(b.playerFreezeRemaining, 0)
  advance(1.55)
  assert.equal(b.playerRecoveryRemaining, 0)
  assert.equal(b.powerUp?.kind, 'speed')
  for (const remaining of [3, 2, 1]) {
    assert.equal(run.damagePlayer('rocket'), true)
    assert.equal(b.hearts, remaining)
    advance(0.05)
    if (remaining > 1) {
      assert.notEqual(b.powerUp?.kind, 'heart')
      advance(1.55)
    }
  }
  const heart = b.powerUp
  assert(heart?.kind === 'heart')
  assert.equal(b.hearts, 1)
  assertPickupFloor(heart.at)
  assert(distanceXZ(heart.at, activeCoin().at) >= 4)
  advance(0.05, heart.at)
  assert.equal(b.hearts, 2)
  assert.equal(b.powerUp, undefined)

  // Further damage, including during later phases, never grants a second repair drop.
  for (const stage of [1, 2, 3] as const) {
    run.clearAttacks()
    run.beginFight(stage)
    b.hearts = 1
    advance(0.05)
    assert.notEqual(b.powerUp?.kind, 'heart')
  }

  advance(1.5)
  advance(4, point(center.x + 27, spawn.y, center.z))
  assert.equal(b.phase, 'FIGHT_3', 'crossing the former arena boundary does not end the fight')
  assert.equal(b.hearts, 1)
  const beforeFreeze = knockbacks
  assert.equal(run.damagePlayer('ice', true), true)
  assert.equal(knockbacks, beforeFreeze)
  assert.equal(b.phase, 'RESULT')
  assert.equal(b.hearts, 0)
  assert.equal(b.result?.defeatedBy, 'ice')
  // The defeated avatar's ice shell is timed by the result cinematic.
  assert.equal(b.playerFreezeRemaining, 0)
  assert.equal(b.playerRecoveryRemaining, 0)

  for (const [mode, maxHp, stars, cooldownScale] of [
    ['hard', 200, 2, 0.8], ['extreme', 300, 3, 0.65], ['normal', 100, 1, 1]
  ] as const) {
    b.rematch(mode)
    assert.equal(b.bossMode, mode)
    assert.equal(b.hp, maxHp)
    assert.equal(b.hearts, 5)
    assert.equal(wardenHeartHalves(b.hp, b.maxHp), 10)
    for (const weapon of kinds) {
      run.clearAttacks()
      run.beginFight(1)
      const other = weapon === 'ice' ? 'rocket' : 'ice'
      stand.receive(weapon, other)
      run.cast('L', weapon, bossTarget)
      assert(Math.abs(run.readyByWeapon[weapon] - b.now - bossStats(weapon, levels[weapon]).cooldown * cooldownScale) < 1e-9)
      const windupDone = b.now + 1.65
      const castEnd = Math.max(windupDone + 0.8, ...run.hazards.map(hazard => hazard.at + hazard.duration))
      assert(Math.abs(run.attackAt - castEnd - 2.35 * cooldownScale) < 1e-9)
    }
    run.clearAttacks()
    b.loadout = { player: 'flame', L: 'ice', R: 'rocket' }
    run.beginFight(1)
    for (const remaining of [4, 3, 2]) {
      advance(1.55)
      assert.equal(run.damagePlayer('rocket'), true)
      assert.equal(b.hearts, remaining)
      advance(0.05)
      assert.notEqual(b.powerUp?.kind, 'heart', mode + ' repair waits until the player has one heart')
    }
    advance(1.55)
    assert.equal(run.damagePlayer('flame'), true)
    assert.equal(b.hearts, 1)
    advance(0.05)
    const repair = b.powerUp
    assert(repair?.kind === 'heart', mode + ' repair appears when one more hit would defeat the player')
    advance(0.05, repair.at)
    assert.equal(b.hearts, 2)
    run.damageBoss(maxHp, stand.chest)
    assert.equal(b.phase, 'REFORGE')
    assert.equal(b.hp, maxHp * 0.8)
    assert.equal(wardenHeartHalves(b.hp, b.maxHp), 8)
    run.beginFight(2)
    run.damageBoss(maxHp, stand.chest)
    assert.equal(b.phase, 'REFORGE_3')
    assert.equal(b.hp, maxHp * 0.4)
    assert.equal(wardenHeartHalves(b.hp, b.maxHp), 4)
    run.beginFight(3)
    b.hearts = 1
    run.damageBoss(maxHp, stand.chest)
    assert.equal(b.result?.won, true)
    assert.equal(b.result?.rewards.stars, 1)
    assert.equal(awardedStars(b.result!.rewards), stars)
    advance(10)
    assert.equal(b.showResult, true)
  }

  // The last hit still attaches its effect after the transition clears live attacks.
  b.rematch()
  b.loadout = { player: 'ice', L: 'flame', R: 'rocket' }
  stand.resetPosition()
  stand.receive('flame', 'rocket')
  run.beginFight(1)
  b.hearts = 1
  const fatalFlameEffect = playerHitEffects.length
  run.cast('L', 'flame', aimAt)
  b.update(run.hazards[0].at - b.now + 0.02, aimAt)
  assert.equal(b.result?.won, false)
  assert.equal(b.result?.defeatedBy, 'flame')
  assert.deepEqual(playerHitEffects.slice(fatalFlameEffect), ['clear', 'flame'])
}

function checkAttacksBeyondFence() {
  const ledge = arenaPoint(2, 0.1, -32.8)
  for (const weapon of kinds) for (const ultimate of [false, true]) {
    const player = weapon === 'ice' ? 'flame' : 'ice'
    const other = weapon === 'rocket' ? 'tesla' : 'rocket'
    const ranked = new RankedRun('ledge-test', newProfile(), {} as Repository, () => {})
    const { battle, warden } = ranked as unknown as {
      battle: Battle & { beginFight(stage: Stage): void; attackAt: number; readyByWeapon: Record<Weapon, number>;
        wardenShots: Record<Weapon, number> }
      warden: WardenMotion
    }
    ranked.tick(0.05)
    warden.receive(weapon, other)
    battle.loadout = { player, L: weapon, R: other }
    battle.beginFight(1)
    battle.attackAt = Infinity

    // Feed the same movement reports used by a solo replay beyond the old 31.5 m limit.
    for (let i = 1; i <= 80; i++) {
      ranked.updateReportedPosition(Vector3.lerp(spawn, ledge, i / 80))
      ranked.tick(0.05)
    }
    const tracked = (ranked as unknown as { player: typeof spawn }).player
    assert(distanceXZ(tracked, ledge) < 1e-6)
    assert(!ranked.updateObservedPosition(arenaPoint(0, 0.1, arenaRecoveryRadius + 0.1)))

    battle.readyByWeapon[other] = Infinity
    battle.wardenShots[weapon] = ultimate ? 2 : 0
    battle.attackAt = battle.now
    const heartsBefore = battle.hearts
    for (let i = 0; i < 140 && battle.hearts === heartsBefore; i++) ranked.tick(0.05)
    assert.equal(battle.hearts, heartsBefore - 1, weapon + (ultimate ? ' ultimate' : '') + ' hits on the outer ledge')
    assert(distanceXZ(warden.basePosition, center) <= 19.7 + 1e-6)
    if (weapon === 'ice' && ultimate) assert(battle.playerFreezeRemaining > 0)
  }
}

async function checkGuidedFight() {
  const levels = newProfile().levels
  for (const ranked of [false, true]) for (const weapon of kinds) {
    let player = spawn
    let shot: Hover | undefined
    let hover: Hover | undefined
    let completionCount = 0
    const stand = new WardenMotion()
    const fx = {
      acquireWarning: () => ({}), recycleWarning() {}, clear() {}, stopCast() {}, ground() {}, sound() {}, sparks() {},
      voltStrike() {}, flameJet() {}, igniteWarden() {}, cryoLaunch() {}, cryoImpact() {}, missileLaunch() {}, missileImpact() {}, playerHit() {}
    } as unknown as BattleEffects
    const repository = { async completeTutorial() { completionCount++ } } as unknown as Repository
    const session = ranked ? new RankedRun('tutorial-test', { ...newProfile(), levels }, repository, () => {}, true) : undefined
    const remote = session as unknown as { battle: Battle; snapshot(): Snapshot } | undefined
    const b = remote?.battle ?? new Battle({
      fx, aim: { get hover() { return hover }, update() { const next = shot; shot = undefined; return next }, clear() {} },
      findWarden: () => stand, onWardenReady() {}, onPlayerFire() {}, onPlayerKnockback() {}, setModal() {},
      project: () => ({ x: 0.5, y: 0.5 }), equip() {}, holster() {}, returnToSpawn() { player = spawn }, dodge() {},
      muzzle: () => point(player.x, center.y + 1.04, player.z), onCoinPicked() {}, onVialPicked() {}, onFinish() {},
      onTutorialComplete() { completionCount++ }
    }, () => levels, () => true)
    const tick = () => session ? session.tick(0.05) : b.update(0.05, player)
    const advance = (seconds: number) => { for (let i = 0; i < seconds * 20; i++) tick() }
    const step = () => remote ? remote.snapshot().tutorialStep : b.tutorialStep
    const move = (at: typeof spawn) => {
      while (distanceXZ(player, at) > 0.05) {
        const next = Vector3.lerp(player, at, Math.min(1, 0.36 / distanceXZ(player, at)))
        player = point(next.x, center.y + 0.1, next.z)
        session?.handle({ type: 'position', at: player })
        tick()
      }
    }
    const shoot = (part: 'torso' | 'leftShin' = 'torso', nextHover?: 'clear' | 'move') => {
      const rig = b.rig!
      const camera = point(player.x, center.y + 10, player.z - 8)
      const direction = Vector3.normalize(Vector3.subtract(rig.weakPointHitVolume(part).center, camera))
      const distance = Math.min(...rig.hitVolumes().map(v => raySphere(camera, direction, v.center, v.radius)))
      assert(Number.isFinite(distance))
      const at = Vector3.add(camera, Vector3.scale(direction, distance))
      if (session) {
        session.handle({ type: 'target', camera, at, fire: true })
        if (nextHover === 'clear') session.handle({ type: 'targetClear' })
        else if (nextHover === 'move') session.handle({ type: 'target', camera, at: spawn, fire: false })
      } else shot = hover = { at, source: point(player.x, center.y + 1.04, player.z), status: 'ready' }
      tick()
    }

    const label = (ranked ? 'ranked ' : 'practice ') + weapon
    advance(2)
    if (session) session.handle({ type: 'continueIntro' })
    else b.continueIntro()
    b.cards = [weapon, ...kinds.filter(id => id !== weapon).slice(0, 2)]
    if (session) session.handle({ type: 'equip', slot: 0 })
    else b.equip(0)
    advance(5)
    assert.equal(step(), 'opening', label)
    const start = b.rig!.basePosition
    advance(20)
    assert.deepEqual(b.rig!.basePosition, start, label)
    assert(!b.coin && !b.powerUp && !b.vial, label)

    move(arenaPoint(0, 0.1, -7.5))
    shoot('torso', weapon === 'ice' || weapon === 'tesla' ? 'clear' : 'move')
    assert.equal(step(), 'weakPoint', label + ' queued opening shot')
    advance(12)
    assert.equal(step(), 'weakPoint', label + ' delayed opening damage')
    assert.equal(b.hp, b.maxHp, label + ' opening shots do not damage the boss')
    assert.equal(b.weakPoint?.part, 'torso', label)
    assert(distanceXZ(start, b.rig!.basePosition) > 0, label + ' chase')
    assert.equal(b.hearts, 5, label)
    assert.equal(remote?.snapshot().ground.length ?? 0, 0)
    assert.equal(b.vial, undefined, label)

    shoot('leftShin')
    assert(b.fireCooldown > 0, label + ' off-target shot accepted')
    advance(8)
    assert.equal(step(), 'weakPoint', label + ' off-target damage')
    assert.equal(b.hp, b.maxHp, label + ' off-target shots do not damage the boss')
    assert.equal(b.vial, undefined, label)

    shoot()
    advance(1.5)
    assert.equal(step(), 'vial', label)
    const vial = b.vial
    assert(vial, label)
    assert.equal(vial.weapon, weapon, label)
    assertPickupFloor(vial.at)
    assert(distanceXZ(player, vial.at) >= 10 - 1e-6, label + ' tutorial vial spawn distance')
    assert(Math.abs(distanceXZ(center, vial.at) - 22) < 1e-6, label + ' tutorial vial near the arena edge')
    assert.equal(b.hp, b.maxHp, label + ' the weak-point lesson does not damage the boss')
    advance(8)
    shoot()
    assert(b.fireCooldown > 0, label + ' normal shot accepted while waiting for the vial')
    advance(2)
    assert.equal(step(), 'vial', label)
    assert.equal(b.hp, b.maxHp, label + ' the boss is still protected while waiting for pickup')
    assert.equal(b.vial, vial, label)
    move(vial.at)
    assert.equal(step(), 'ultimate', label)
    assert.equal(completionCount, 0, label)
    assert.equal(b.vial, undefined, label)
    assert.equal(b.fireCooldown, 0, label)
    assert(b.ultimateReady, label)
    move(point(b.rig!.basePosition.x, center.y + 0.1, b.rig!.basePosition.z - 7))
    shoot()
    assert.equal(step(), undefined, label)
    await Promise.resolve()
    assert.equal(completionCount, 1, label)
    assert.equal(b.ultimateReady, false, label)
    assert.equal(b.hearts, 5, label)
    assert((b as unknown as { attackAt: number }).attackAt >= b.now + 1.89, label)
    advance(2)
    assert(b.hp < b.maxHp, label + ' the first ultimate damages the boss')

    const control = b as unknown as { finish(won: boolean, cause: string): void }
    control.finish(false, 'Tutorial rematch check')
    advance(1)
    if (session) session.handle({ type: 'rematch' })
    else b.rematch()
    player = spawn
    advance(3)
    if (session) session.handle({ type: 'equip', slot: 0 })
    else b.equip(0)
    advance(5)
    assert.equal(b.phase, 'FIGHT_1', label)
    assert.equal(step(), undefined, label + ' rematch')
  }
}

function checkSoloReplay() {
  function verify<T>(replay: Generator<void, T>) {
    let next = replay.next()
    while (!next.done) next = replay.next()
    return next.value
  }

  const incomingTape = (tape: SoloTape): unknown => JSON.parse(encodeSoloTape(tape))
  for (const rematch of [false, true]) for (const guided of [false, true]) {
    const ticket: SoloTicket = { id: 'replay-check', seed: 58376, profile: newProfile(), guidedFirstFight: guided }
    ticket.profile.tutorialComplete = !guided
    const warden = new WardenMotion()
    let frame!: Snapshot
    let terminalTape: SoloTape | undefined
    let player = spawn
    let playerAttacks = 0
    const run = new SoloRun(ticket, next => {
      frame = next
      warden.sync(next.pose, 2)
      if (next.effects.some(event => event[0] === 'playerAttack')) playerAttacks++
    }, tape => { terminalTape = tape })

    function advance(ticks: number) {
      for (let i = 0; i < ticks; i++) run.step()
    }
    function move(at: typeof spawn) {
      for (let i = 0; i < 200 && distanceXZ(player, at) > 0.05; i++) {
        const next = Vector3.lerp(player, at, Math.min(1, 0.19 / distanceXZ(player, at)))
        player = point(next.x, center.y + 0.1, next.z)
        run.input({ type: 'position', at: player })
        run.step()
      }
      assert(distanceXZ(player, at) <= 0.05)
    }
    function shoot() {
      const camera = point(player.x, center.y + 10, player.z - 8)
      const direction = Vector3.normalize(Vector3.subtract(warden.weakPointHitVolume('torso').center, camera))
      const distance = Math.min(...warden.hitVolumes().map(v => raySphere(camera, direction, v.center, v.radius)))
      assert(Number.isFinite(distance))
      run.input({ type: 'target', camera, at: Vector3.add(camera, Vector3.scale(direction, distance)), fire: true })
      run.step()
    }

    if (rematch) {
      run.input({ type: 'beginRematch', bossMode: 'normal', revive: true })
      assert.match(frame.pose.clip, /Robot_Reassembly/)
    }
    let selected = false
    for (let i = 0; i < 360 && frame?.phase !== 'FIGHT_1'; i++) {
      run.step()
      if (frame.phase === 'INTRO') {
        assert(!rematch)
        run.input({ type: 'continueIntro' })
      }
      if (frame.phase === 'SELECT_1' && frame.cards?.length === 3 && !selected) {
        selected = true
        run.input({ type: 'equip', slot: 0 })
        assert(frame.flight, 'card selection publishes at the input tick')
      }
    }
    assert(selected && frame.phase === 'FIGHT_1')
    move(arenaPoint(0, 0.1, -7.5))

    if (guided) {
      assert.equal(frame.tutorialStep, 'opening')
      shoot()
      assert.equal(frame.tutorialStep, 'weakPoint')
      advance(180)
      shoot()
      advance(75)
      assert.equal(frame.tutorialStep, 'vial')
      assert(frame.vial)
      move(frame.vial.at)
      assert.equal(frame.tutorialStep, 'ultimate')
      move(point(warden.basePosition.x, center.y + 0.1, warden.basePosition.z - 7))
      const beforeUltimate = run.captureTape()
      shoot()
      assert(run.tutorialComplete && playerAttacks >= 3)
      const tape = run.captureTape()
      assert(tape)
      assert(verify(verifySoloTutorial(ticket, tape)))
      assert(verify(verifySoloTutorial(ticket, incomingTape(tape))))
      assert(!verify(verifySoloTutorial(ticket, beforeUltimate)))
      assert(!verify(verifySoloTutorial(ticket, { ...tape, ticks: tape.ticks + 1 })))
      assert.equal(verify(verifySoloRun(ticket, tape)), undefined)
      continue
    }

    while (!run.result && run.tickCount < 6000) run.step()
    assert(run.result && terminalTape && frame.result && !frame.result.won)
    assert.equal(terminalTape.ticks, run.tickCount)
    const verified = { reward: run.result, tutorialComplete: true }
    assert.deepEqual(verify(verifySoloRun(ticket, terminalTape)), verified)
    assert.deepEqual(verify(verifySoloRun(ticket, incomingTape(terminalTape))), verified)
    assert.equal(verify(verifySoloRun(ticket, { ...terminalTape, ticks: terminalTape.ticks + 1 })), undefined)
    assert.equal(verify(verifySoloRun(ticket, [1, terminalTape.ticks, [0, 99]])), undefined)
  }
}

function checkRankedPosition(repository: Repository, observed: boolean) {
  const profile = newProfile()
  const messages: ServerMessage[] = []
  const session = new RankedRun('observed-position-test', profile, repository, message => messages.push(message), true)
  const run = session as unknown as { battle: Battle; player: typeof spawn; nextFrame: number }
  const { battle } = run
  for (let step = 0; step < 40; step++) session.tick(0.05)
  session.handle({ type: 'continueIntro' })
  const selection = messages.at(-1)
  assert(selection?.type === 'snapshot' && selection.frame.phase === 'SELECT_1', 'Play publishes the cards immediately')
  battle.cards = ['flame', 'ice', 'rocket']
  session.handle({ type: 'equip', slot: 0 })
  const equipment = messages.at(-1)
  assert(equipment?.type === 'snapshot' && equipment.frame.flight?.pick === 0, 'accepted card choice publishes immediately')
  for (let step = 0; step < 100; step++) session.tick(0.05)
  assert(battle.combat)
  assert.equal(battle.loadout?.player, 'flame')

  const player = ground(arenaPoint(0, 0, -5))
  const camera = arenaPoint(0, 27, -29)
  const rig = battle.rig!
  const direction = Vector3.normalize(Vector3.subtract(rig.chest, camera))
  const hit = Math.min(...rig.hitVolumes().map(volume => raySphere(camera, direction, volume.center, volume.radius)))
  assert(Number.isFinite(hit))
  const at = Vector3.add(camera, Vector3.scale(direction, hit))
  const range = playerStats('flame', profile.levels.flame).range
  assert(distanceXZ(spawn, at) > range && distanceXZ(player, at) < range)
  const fire = () => {
    session.handle({ type: 'target', camera, at, fire: true })
    session.tick(0.05)
  }

  session.handle({ type: 'position', at: player })
  assert.deepEqual(run.player, spawn, 'raw client position still has a movement budget')
  session.updateObservedPosition(point(player.x, center.y + 200, player.z))
  assert.deepEqual(run.player, spawn, 'the server ignores out-of-bounds observed positions')
  fire()
  assert.equal(battle.fireCooldown, 0, 'out of range until the server observes an in-bounds position')

  if (observed) {
    assert(session.updateObservedPosition(player))
  } else {
    session.updateReportedPosition(point(player.x, center.y + 200, player.z))
    assert.deepEqual(run.player, spawn, 'reported positions must also stay in the arena')
    session.updateReportedPosition(player)
    assert(distanceXZ(run.player, spawn) <= 2.5, 'a missing native Transform does not permit a teleport')
    assert(distanceXZ(run.player, player) > 0)
    fire()
    assert.equal(battle.fireCooldown, 0, 'a single oversized report cannot enable the shot')

    for (let step = 0; step < 35; step++) {
      session.tick(0.05)
      session.updateReportedPosition(player)
    }
    assert.deepEqual(run.player, player, 'successive updates recover when no native Transform arrives')
  }
  // A limb beside the ray becomes a much earlier hit only after adding padding.
  const originalHitVolumes = rig.hitVolumes.bind(rig)
  const sideways = Vector3.normalize(Vector3.cross(direction, Vector3.Up()))
  const limbCenter = Vector3.add(
    Vector3.add(camera, Vector3.scale(direction, hit - 4)),
    Vector3.scale(sideways, 1.15)
  )
  assert.equal(raySphere(camera, direction, limbCenter, 1), Infinity)
  assert(hit - raySphere(camera, direction, limbCenter, 1.4) > 1.7)
  rig.hitVolumes = () => [...originalHitVolumes(), { center: limbCenter, radius: 1 }]

  run.nextFrame = Infinity
  messages.length = 0
  fire()
  assert(battle.fireCooldown > 0, 'a valid in-range hit fires even when padding catches a different limb')
  assert(messages.some(message => message.type === 'snapshot' &&
    message.frame.effects.some(effect => effect[0] === 'playerAttack')),
  'accepted shot publishes before the next periodic update')
}

function checkReturningRankedPickups(repository: Repository) {
  for (const profile of [
    { ...newProfile(), tutorialComplete: true },
    { ...newProfile(), coins: 1 },
    { ...newProfile(), levels: { ...newProfile().levels, flame: 1 } }
  ]) {
    const frames: ServerMessage[] = []
    const session = new RankedRun('returning-player-test', profile, repository, message => frames.push(message), true)
    const run = session as unknown as { battle: Battle; nextFrame: number; movementCredit: number; player: typeof spawn }
    const { battle } = run
    for (let step = 0; step < 40; step++) session.tick(0.05)
    session.handle({ type: 'continueIntro' })
    battle.cards = ['flame', 'ice', 'rocket']
    session.handle({ type: 'equip', slot: 0 })
    for (let step = 0; step < 100; step++) session.tick(0.05)
    assert(battle.combat)
    assert.equal(battle.tutorialStep, undefined, 'saved progress wins over a pre-profile tutorial request')

    const pickupAt = point(spawn.x, center.y + 0.86, spawn.z + 30)
    battle.coin = { id: 0, at: pickupAt }
    battle.powerUp = { kind: 'speed', at: pickupAt }
    const timing = battle as unknown as { attackAt: number }
    timing.attackAt = Infinity
    // Suppress periodic updates to prove that the pickup itself publishes a new frame.
    run.nextFrame = Infinity
    frames.length = 0
    for (let step = 1; step <= 60 && !battle.collectedCoins; step++) {
      session.updateReportedPosition(point(spawn.x, spawn.y, spawn.z + 0.55 * step))
      session.tick(0.05)
    }

    assert.equal(battle.collectedCoins, 1, 'ranked movement can collect a coin at full sprint')
    assert(battle.speedBoostRemaining > 0, 'ranked movement can collect a power-up at full sprint')
    assert(frames.some(message => message.type === 'snapshot' &&
      message.frame.collectedCoins === 1 && (message.frame.speedBoostRemaining ?? 0) > 0),
    'ranked pickups publish immediately')

    run.movementCredit = 0
    session.tick(0.05)
    const boostedStep = point(run.player.x + 0.88, run.player.y, run.player.z)
    session.updateReportedPosition(boostedStep)
    assert(distanceXZ(run.player, boostedStep) < 1e-6, 'ranked movement accepts 17.6 m/s boosted sprint')
  }
}

async function checkDatabase() {
  const db = new PGlite()
  try {
    const database: Database = {
      query: (sql, args) => args ? db.query(sql, args) : db.exec(sql).then(result => ({ rows: result[0]?.rows ?? [] })),
      transaction: work => db.transaction(tx => work({ query: (sql, args) => tx.query(sql, args) }))
    }
    const repository = new Repository(database)
    await repository.setup()
    const one = wallet(1), two = wallet(2), three = wallet(3)
    await Promise.all([repository.player(one, 'One'), repository.player(two, 'Two'), repository.player(three, 'Three')])
    const id = randomUUID()
    await Promise.all([repository.settle(one, id, reward(3, upgradeCosts[0])), repository.settle(one, id, reward(3, upgradeCosts[0]))])
    assert.deepEqual(await repository.player(one, 'One'), { ...newProfile(), coins: upgradeCosts[0], stars: 3 })
    await repository.settle(one, randomUUID(), reward(0, 2))
    assert.equal((await repository.player(one, 'One')).coins, upgradeCosts[0] + 2)
    await repository.settle(two, randomUUID(), reward(3, 0, 200_000))
    await repository.settle(three, randomUUID(), reward(2, 0, 185_000))
    await repository.settle(three, randomUUID(), reward(1, 0, 180_000))
    assert.deepEqual((await repository.leaderboard(one)).top.map(row => row.name), ['Two', 'One', 'Three'])

    for (let index = 0; index < 12; index++) {
      const contender = wallet(10 + index)
      await repository.player(contender, `Contender ${index + 1}`)
      await repository.settle(contender, randomUUID(), reward(3, 0))
      await repository.settle(contender, randomUUID(), reward(1, 0))
    }
    const rankedLeader = await repository.leaderboard(wallet(10))
    assert.equal(rankedLeader.top.length, 15)
    assert.deepEqual(rankedLeader.top.slice(0, 12), Array.from({ length: 12 }, (_, index) => ({
      rank: index + 1, name: `Contender ${index + 1}`, stars: 4
    })))
    assert.deepEqual(rankedLeader.own, rankedLeader.top[0])
    assert.deepEqual((await repository.leaderboard(wallet(20))).own, rankedLeader.top[10])
    assert.deepEqual((await repository.leaderboard(one)).own, { rank: 14, name: 'One', stars: 3 })
    assert.deepEqual((await repository.leaderboard(three)).own, { rank: 15, name: 'Three', stars: 3 })
    const newcomer = wallet(30)
    assert(!hasCompletedTutorial(await repository.player(newcomer, 'Newcomer')))
    assert.equal((await repository.leaderboard(newcomer)).own, undefined)
    await Promise.all([repository.completeTutorial(newcomer), repository.completeTutorial(newcomer)])
    const rejoined = await new Repository(database).player(newcomer, 'Newcomer')
    assert.deepEqual(rejoined, { ...newProfile(), tutorialComplete: true })
    assert(hasCompletedTutorial(rejoined))
    assert(hasCompletedTutorial(await repository.player(one, 'One')))
    const returningRun = new RankedRun(newcomer, rejoined, repository, () => {})
    for (let step = 0; step < 40; step++) returningRun.tick(0.05)
    returningRun.handle({ type: 'continueIntro', bossMode: 'hard' })
    const returningBattle = (returningRun as unknown as { battle: Battle }).battle
    assert.equal(returningBattle.phase, 'SELECT_1')
    assert.equal(returningBattle.maxHp, 200)

    await db.query(`
      INSERT INTO backfire_players (wallet, name, stars, best_stars, best_ms, levels)
      SELECT '0x' || lpad(to_hex(1000 + rank), 40, '0'), 'Contender ' || rank, 4, 3, 211000, $1::jsonb
      FROM generate_series(13, 102) AS contender(rank)
    `, [JSON.stringify(newProfile().levels)])
    const lastOnBoard = await repository.leaderboard(wallet(1100))
    assert.deepEqual(lastOnBoard.top, Array.from({ length: 100 }, (_, index) => ({
      rank: index + 1, name: `Contender ${index + 1}`, stars: 4
    })))
    assert.deepEqual(lastOnBoard.own, lastOnBoard.top[99])
    const outsideTop = await repository.leaderboard(wallet(1101))
    assert.deepEqual(outsideTop.top, lastOnBoard.top)
    assert.deepEqual(outsideTop.own, { rank: 101, name: 'Contender 101', stars: 4 })

    const duplicate = await Promise.all([repository.upgrade(one, 'flame', 0), repository.upgrade(one, 'flame', 0)])
    assert.equal(duplicate.filter(item => item.bought).length, 1)
    assert.equal((await repository.player(one, 'One')).coins, 2)
    assert.equal((await repository.upgrade(one, 'flame', 1)).bought, false)
    await db.query('UPDATE backfire_players SET coins = $1, levels = $2 WHERE wallet = $3',
      [kinds.length * upgradeCosts.reduce<number>((sum, cost) => sum + cost, 0), JSON.stringify(newProfile().levels), one])
    for (const weapon of kinds) for (let level = 0; level < 5; level++)
      assert.equal((await repository.upgrade(one, weapon, level)).bought, true)
    assert.deepEqual(await repository.player(one, 'One'), {
      coins: 0, stars: 3, levels: { flame: 5, ice: 5, rocket: 5, tesla: 5 }
    })
    assert.equal((await repository.upgrade(one, 'ice', 5)).bought, false)

    const frames: ServerMessage[] = []
    const session = new RankedRun(two, await repository.player(two, 'Two'), repository, message => frames.push(message))
    session.handle({ type: 'equip', slot: -1 })
    session.handle({ type: 'position', at: arenaPoint(0, 200, 0) })
    session.tick(.05)
    assert(frames.some(item => item.type === 'snapshot' && item.frame.hearts === 5 && item.frame.hp === 100 &&
      item.frame.bossMode === 'normal'))
    // Ranked inputs must also be rejected at the server while the freeze is active.
    const frozenRun = session as unknown as {
      battle: { phase: string; now: number; playerFrozenUntil: number; damagePlayer(weapon: Weapon): boolean }
      player: typeof spawn; pendingShot?: { at: typeof spawn }; dodgePending: boolean; snapshot(): Snapshot
    }
    frozenRun.battle.phase = 'FIGHT_1'
    frozenRun.battle.playerFrozenUntil = frozenRun.battle.now + cryoFreezeSeconds
    const step = point(spawn.x + 0.5, spawn.y, spawn.z)
    const sendInputs = () => {
      session.handle({ type: 'position', at: step })
      session.handle({ type: 'target', camera: spawn, at: step, fire: true })
      session.handle({ type: 'dodge' })
    }
    sendInputs()
    assert.deepEqual(frozenRun.player, spawn)
    assert(!frozenRun.pendingShot && !frozenRun.dodgePending)
    assert(Math.abs(frozenRun.snapshot().playerFreezeRemaining! - cryoFreezeSeconds) < 1e-9)
    frozenRun.battle.now = frozenRun.battle.playerFrozenUntil
    sendInputs()
    assert.deepEqual(frozenRun.player, step)
    assert(frozenRun.pendingShot && frozenRun.dodgePending)
    assert.equal(frozenRun.snapshot().playerFreezeRemaining, 0)

    assert.equal(frozenRun.battle.damagePlayer('rocket'), true)
    const push = frozenRun.snapshot().effects.find(effect => effect[0] === 'playerKnockback')
    assert(push)
    const impulse = push[1]
    const strength = Math.hypot(impulse.x, impulse.z)
    const x = impulse.x / strength, z = impulse.z / strength
    session.handle({ type: 'position', at: point(step.x + z, step.y, step.z - x) })
    assert.deepEqual(frozenRun.player, step)
    const landing = point(step.x + 2.65 * x, step.y, step.z + 2.65 * z)
    session.handle({ type: 'position', at: landing })
    assert.deepEqual(frozenRun.player, landing)
    session.handle({ type: 'target', camera: spawn, at: step, fire: true })
    session.handle({ type: 'dodge' })
    assert(!frozenRun.pendingShot && !frozenRun.dodgePending)
    for (const weapon of ['flame', 'ice', 'rocket', 'tesla'] as const) {
      frozenRun.battle.now += 2
      assert.equal(frozenRun.battle.damagePlayer(weapon), true)
    }
    assert.equal(frozenRun.snapshot().result?.defeatedBy, 'tesla')

    const modeSession = new RankedRun(two, await repository.player(two, 'Two'), repository, () => {})
    modeSession.tick(.05)
    const modeRun = modeSession as unknown as { battle: { phase: string; finalOverlay: boolean }; snapshot(): Snapshot }
    modeSession.handle({ type: 'rematch', bossMode: 'extreme' })
    assert.equal(modeRun.snapshot().hp, 100)
    for (let i = 0; i < 40; i++) modeSession.tick(0.05)
    modeSession.handle({ type: 'continueIntro', bossMode: 'hard' })
    assert.equal(modeRun.snapshot().phase, 'SELECT_1')
    assert.equal(modeRun.snapshot().hearts, 5)
    modeRun.battle.phase = 'RESULT'
    modeRun.battle.finalOverlay = true
    modeSession.handle({ type: 'rematch', bossMode: 'invalid' } as unknown as ClientMessage)
    assert.equal(modeRun.snapshot().phase, 'RESULT')
    for (const [bossMode, hp] of [['hard', 200], ['extreme', 300], ['normal', 100]] as const) {
      modeRun.battle.phase = 'RESULT'
      modeRun.battle.finalOverlay = true
      modeSession.handle({ type: 'rematch', bossMode })
      assert.equal(modeRun.snapshot().bossMode, bossMode)
      assert.equal(modeRun.snapshot().hp, hp)
      assert.equal(modeRun.snapshot().hearts, 5)
    }
    const extremePlayer = wallet(31), extremeRound = randomUUID()
    await repository.player(extremePlayer, 'Extreme')
    const extremeReward = roundRewards(true, 5, 180_000, 0, 2, 'extreme')
    await Promise.all([repository.settle(extremePlayer, extremeRound, extremeReward),
      repository.settle(extremePlayer, extremeRound, extremeReward)])
    assert.deepEqual(await repository.player(extremePlayer, 'Extreme'), { ...newProfile(), stars: 9, coins: 2 })
    assert.equal((await repository.leaderboard(extremePlayer)).own?.stars, 9)
    checkRankedPosition(repository, true)
    checkRankedPosition(repository, false)
    checkReturningRankedPickups(repository)
    await checkTransport(repository, new Repository(database))
  } finally {
    await db.close()
  }
}

function signedRequest() {
  // Disposable test wallets provide a real ADR-44 signature without any account credentials.
  const { createUnsafeIdentity } = require('@dcl/crypto/dist/crypto')
  const owner = createUnsafeIdentity(), ephemeral = createUnsafeIdentity()
  const timestamp = String(Date.now()), metadata = '{}'
  const chain = Authenticator.createAuthChain(owner, ephemeral, 10, 'post:/session:' + timestamp + ':' + metadata)
  const headers: Record<string, string> = { [AUTH_TIMESTAMP_HEADER]: timestamp, [AUTH_METADATA_HEADER]: metadata }
  chain.forEach((step, index) => { headers[AUTH_CHAIN_HEADER_PREFIX + index] = JSON.stringify(step) })
  return { headers, wallet: owner.address.toLowerCase() as string }
}

async function checkSignedSession() {
  const { headers, wallet } = signedRequest()
  assert.equal(await authenticate({ headers } as IncomingMessage), wallet)
  assert.equal(await authenticate({ headers } as IncomingMessage), undefined)
}

async function checkTransport(repository: Repository, peerRepository: Repository) {
  const service = await startRankedService(repository, 0, '127.0.0.1', async () => 'First realm player')
  try {
    const peer = await startRankedService(peerRepository, 0, '127.0.0.1', async () => 'Second realm player')
    try {
      const first = signedRequest(), second = signedRequest()
      await repository.player(first.wallet, 'First realm player')
      await peerRepository.player(second.wallet, 'Second realm player')
      await repository.settle(first.wallet, randomUUID(), reward(2, 7))
      await peerRepository.settle(second.wallet, randomUUID(), roundRewards(true, 5, 200_000, 0, 7, 'hard'))

      const [firstBoard, secondBoard] = await Promise.all([
        readRankedBoard(service.port, first.headers, 2),
        readRankedBoard(peer.port, second.headers, 6)
      ])
      assert.deepEqual(firstBoard.top, secondBoard.top)
      assert.equal(firstBoard.top.length, 100)
      assert.equal(firstBoard.top[99].rank, 100)
      assert.equal(firstBoard.own?.stars, 2)
      assert(firstBoard.own && firstBoard.own.rank > 100)
      assert.deepEqual(secondBoard.own, { rank: 2, name: 'Second realm player', stars: 6 })
      assert.deepEqual(firstBoard.top[1], secondBoard.own)
    } finally { await peer.stop() }
  } finally { await service.stop() }
}

async function readRankedBoard(port: number, headers: Record<string, string>, stars: number) {
  const origin = 'http://127.0.0.1:' + port
  assert.equal((await fetch(origin + '/health')).status, 200)
  assert.equal((await fetch(origin + '/session', { method: 'POST' })).status, 401)
  const response = await fetch(origin + '/session', { method: 'POST', headers })
  assert.equal(response.status, 200)
  const { ticket } = await response.json() as { ticket: string }
  const socket = new WebSocket(origin.replace('http:', 'ws:') + '/battle')
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    return await new Promise<Leaderboard>((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error('Ranked socket test timed out')), 4000)
      socket.on('error', reject)
      socket.once('open', () => socket.send(JSON.stringify({ type: 'authenticate', ticket })))
      socket.on('message', payload => {
        try {
          const message = JSON.parse(payload.toString()) as ServerMessage
          if (message.type === 'profile') {
            assert.equal(message.profile.coins, 7)
            assert.equal(message.profile.stars, stars)
            socket.send(JSON.stringify({ type: 'leaderboard' }))
          }
          if (message.type === 'leaderboard') resolve(message.board)
        } catch (error) { reject(error) }
      })
    })
  } finally {
    clearTimeout(timeout)
    socket.close()
  }
}

async function main() {
  checkRules()
  checkBattle()
  checkAttacksBeyondFence()
  await checkGuidedFight()
  checkSoloReplay()
  await checkNativeLeaderboardNames()
  await checkNativeWeaponUpgradeSaves()
  await checkDatabase()
  await checkSignedSession()
  console.log('BACKFIRE verified the guided fight, star tiers, pickups, combat timing, 20 upgrades, durable settlement, shared rankings, and signed sessions')
}
void main().catch(error => { console.error(error); process.exitCode = 1 })
