import { Vector3 } from '@dcl/sdk/math'
import type { Hover } from './aim'
import type { FX, FieldSprite } from './fx'
import { basicFields, Field } from './patterns'
import {
  aimGuideVisible, assign, bossHpByMode, type BossMode, center, clamp01, contains, cryoFreezeSeconds, distanceXZ, draw, flameBurnSeconds, flameHitFlareSeconds, flameTickCount, flameTickInterval,
  ground, isFight, isSelection, Phase, phaseStage, playerDash, playerHeartCount, playerKnockback, playerKnockdownSeconds, point, Point, raySphere, Side, spawn, Stage, wardenMaxHp, wardenPhaseFloor, WardenTravel, wardenTravel, Weapon, weapons, withinArena
} from './rules'
import { MissileFlight, missilePoint, salvoContact, salvoDuration, salvoInterval, salvoLanes, salvoTargets } from './rockets'
import { redBodyPulse, WardenMotion, weakPointParts, type HitPulseTint, type WeakPointPart } from './wardenMotion'
import { bossStats, CoinPickup, coinRespawnSeconds, damage, Levels, pickupBossGateLimitZ, pickupFloorPoint, pickupFloorRadius, playerStats, PowerUpKind, PowerUpPickup, Rewards, roundRewards, speedBoostSeconds, speedRespawnSeconds, VialPickup } from './progression'

export type BattleEffects = Pick<FX, 'acquireWarning' | 'recycleWarning' | 'clear' | 'stopCast' | 'ground' | 'sound' | 'sparks' | 'voltStrike' | 'flameJet' | 'igniteWarden' | 'cryoLaunch' | 'cryoImpact' | 'missileLaunch' | 'missileImpact' | 'playerHit'>
export type BattleAim = {
  hover?: Hover
  clear(): void
  hideGuide?(): void
  update(time: number, warden: WardenMotion, player: Point, range: number, ready: boolean,
    showGuide: boolean, weakPoint?: WeakPointPart): Hover | undefined
}
export type BattlePorts = {
  fx: BattleEffects
  clientCardAudio?: boolean
  aim: BattleAim
  findWarden(): WardenMotion | undefined
  onWardenReady(): void
  onPlayerFire(target: Point): void
  onPlayerKnockback(impulse: Point, reach: number): void
  setModal(value: boolean): void
  project(position: Point): { x: number; y: number }
  equip(weapon: Weapon): void
  holster(): void
  returnToSpawn(): void
  dodge(): void
  muzzle(target: Point, player: Point): Point
  onCoinPicked(coin: CoinPickup, count: number): void
  onVialPicked(vial: VialPickup): void
  onTutorialComplete?(): void
  onFinish(rewards: Rewards): void
}


const legacyCardDeal = { delay: 0.14, stagger: 0.16, duration: 0.47 } as const

const groundWarningTint = [1, 0.015, 0.12] as const
const groundWarningPulseSeconds = 0.62
const weakPointSeconds = 10
const weakPointDamageScale = 2
const playerUltimateDamageScale = 2
const playerUltimateWeakPointDamageScale = 3
const flameMuzzleClearance = 7.5
const rocketReactionGain = 0.32
const voltReactionGain = 0.35

const wardenPacing = {
  1: { pace: 1, approach: 5.8, firstAttack: 1.9, firstWindup: 1.65, windup: 1.21, cooldown: 1, recovery: 2.35 },
  2: { pace: 1.25, approach: 5.4, firstAttack: 1.45, firstWindup: 1.44, windup: 0.93, cooldown: 0.82, recovery: 0.72 },
  3: { pace: 1.52, approach: 4.9, firstAttack: 1, firstWindup: 1.2, windup: 0.76, cooldown: 0.66, recovery: 0.30 }
} as const
const wardenCooldownScale = { normal: 1, hard: 0.8, extreme: 0.65 } as const satisfies Record<BossMode, number>
const wardenHeartsPerHit = 1

type Job = { when: number; fn: () => void; cast?: number }
const wardenIronAccents = {
  step: { every: 4, volume: 0.25, pitch: 0.87 },
  hit: { every: 3, volume: 0.36, pitch: 1.10 },
  charge: { every: 2, volume: 0.45, pitch: 0.92 },
  attack: { every: 3, volume: 0.38, pitch: 0.98 }
} as const
type Hazard = Field & { iceId?: number; missileId?: number; at: number; sprite?: FieldSprite; hit: boolean; activated: boolean; cast: number; ultimate: boolean }
export type TutorialStep = 'opening' | 'weakPoint' | 'vial' | 'ultimate'
type TutorialShot = 'opening' | 'followup'
type UltimateHit = { weakPointBonus: number }
type BossHit = {
  playReaction?: boolean; pose?: 'Got_Hit' | 'Frozen'; tint?: HitPulseTint; direct?: boolean
  reactionGain?: number; tutorialShot?: TutorialShot; ultimateHit?: UltimateHit; weapon?: Weapon
}
type Projectile = MissileFlight & {
  id: number; weapon: 'ice' | 'rocket'; freezing: boolean; damage: number; time: number; position: Point
  tutorialShot?: TutorialShot; ultimateHit?: UltimateHit
}
export type Result = {
  won: boolean; cause: string; phase: Stage; hits: number; rewards: Rewards
  defeatedBy?: Weapon; finishingWeapon?: Weapon
}
export type WeakPoint = { part: WeakPointPart; until: number }
export type Flight = { when: number; slots: { x: number; y: number }[]; pick: number }

export class Battle {
  phase: Phase = 'READY'
  now = 0
  hp = wardenMaxHp
  private mode: BossMode = 'normal'
  get bossMode() { return this.mode }
  get maxHp() { return bossHpByMode[this.mode] }
  hearts = playerHeartCount
  cards: Weapon[] = []
  choiceAt = 0
  flight?: Flight
  result?: Result
  overheating = false
  loadout?: ReturnType<typeof assign>
  readyAt = 0
  protected warden?: WardenMotion
  protected muzzleFlashAt = -1
  private combatSeconds = 0
  private guidedStep?: TutorialStep
  private tutorialStarted = false
  coin?: CoinPickup
  powerUp?: PowerUpPickup
  vial?: VialPickup
  private normalShotsSinceVial = 0
  private chargedWeapon?: Weapon
  private repairClaimed = false
  private repairPickup?: PowerUpPickup
  private nextSpeedAt = speedRespawnSeconds
  private speedBoostUntil = 0
  private exposedWeakPoint?: WeakPoint
  collectedCoins = 0
  private nextCoinAt = 0
  resultAt = 0
  private hits = 0
  private opening?: Weapon[]
  private introSeen = false
  private deathCount = 0
  private reassembling = false
  private finalOverlay = false
  private modal = false
  private jobs: Job[] = []
  private hazards: Hazard[] = []
  private projectiles: Projectile[] = []
  private wardenShots: Record<Weapon, number> = { flame: 0, ice: 0, rocket: 0, tesla: 0 }
  private playerFrozenUntil = 0
  private playerKnockedDownUntil = 0
  private projectileId = 0
  private activeCast?: number
  private castCounter = 0
  private readyByWeapon: Record<Weapon, number> = { flame: 0, ice: 0, rocket: 0, tesla: 0 }
  private travel: WardenTravel = 'idle'
  private readonly wardenIronCounts = { step: 0, hit: 0, charge: 0, attack: 0 }
  private nextWardenIronAt = 0
  private nextPivotAt = 0
  private nextStumbleAt = 0
  private stumbleUntil = 0
  private attackAt = 0
  private attackMotionUntil = 0
  private attackKind?: Weapon
  private repeats = 0
  private firstStrike = true
  private cooldownTaunted = false
  private cooldownUntil = 0
  private dodgeUntil = 0
  private protectUntil = 0
  private electric = 0
  protected recoil = 0
  protected pulseUntil = 0
  private pulseTint: HitPulseTint = 'damage'
  private reactionUntil = 0
  protected lastPlayer: Point = spawn
  protected player: Point = spawn
  private remainStill = 0

  constructor(protected readonly ports: BattlePorts, private readonly levels: () => Levels,
    private readonly shouldGuideFirstFight = () => false, private readonly random = () => Math.random()) {}

  private get fx() { return this.ports.fx }

  private wardenIronAccent(event: keyof typeof wardenIronAccents, at: Point, cast?: number, gain = 1) {
    const { every, volume, pitch } = wardenIronAccents[event]
    if (++this.wardenIronCounts[event] % every !== 0 || this.now < this.nextWardenIronAt) return
    this.nextWardenIronAt = this.now + 0.30
    this.fx.sound('warden-iron-glance', at, volume * gain, true, cast, pitch)
  }
  private get aim() { return this.ports.aim }
  get rig() { return this.warden }
  get cooldown() { return this.loadout ? this.stats(this.loadout.player).cooldown : 0 }
  get flashAt() { return this.muzzleFlashAt }
  get flash() { return clamp01((this.pulseUntil - this.now) / 0.23) }
  get flashTint() { return this.pulseTint }
  get ultimateReady() { return this.combat && this.chargedWeapon !== undefined && this.chargedWeapon === this.loadout?.player }
  get rocketUltimate() { return this.loadout?.player === 'rocket' && this.ultimateReady }
  get kick() { return this.recoil }
  stats(weapon: Weapon) { return playerStats(weapon, this.levels()[weapon]) }
  private armorStats(weapon: Weapon) { return bossStats(weapon, this.levels()[weapon]) }

  get combat() { return isFight(this.phase) }
  get selecting() { return isSelection(this.phase) }
  get showResult() { return this.phase === 'RESULT' && this.finalOverlay }
  get stage() { return phaseStage(this.phase, this.result?.phase) }
  get hover() { return this.aim.hover }
  get speedBoostRemaining() { return this.combat ? Math.max(0, this.speedBoostUntil - this.now) : 0 }
  get tutorialStep() { return this.combat ? this.guidedStep : undefined }
  get weakPoint(): WeakPoint | undefined {
    if (this.tutorialStep === 'weakPoint') return { part: 'torso', until: this.now + weakPointSeconds }
    return this.exposedWeakPoint && this.combat && this.now < this.exposedWeakPoint.until ? this.exposedWeakPoint : undefined
  }
  get fireCooldown() { return Math.max(0, this.cooldownUntil - this.now) }
  get playerFreezeRemaining() { return Math.max(0, this.playerFrozenUntil - this.now) }
  get playerRecoveryRemaining() { return Math.max(0, this.playerFrozenUntil - this.now, this.playerKnockedDownUntil - this.now) }
  get dodgeCooldown() { return Math.max(0, this.dodgeUntil - this.now) }

  private later(seconds: number, fn: () => void, cast?: number) {
    this.jobs.push({ when: this.now + seconds, fn, cast })
  }

  private updateJobs() {
    this.jobs.sort((a, b) => a.when - b.when)
    while (this.jobs.length && this.jobs[0].when <= this.now) {
      const job = this.jobs.shift()!
      if (job.cast === undefined || job.cast === this.activeCast) job.fn()
    }
  }

  private setModal(value: boolean) {
    if (this.modal === value) return
    this.modal = value
    this.ports.setModal(value)
  }

  private clearAttacks() {
    this.jobs.length = 0
    for (const h of this.hazards) this.recycleWarning(h)
    this.hazards.length = 0
    this.projectiles.length = 0
    this.aim.clear()
    this.fx.clear()
    this.muzzleFlashAt = -1
    this.activeCast = undefined
    this.attackMotionUntil = 0
    this.reactionUntil = 0
    this.playerFrozenUntil = 0
    this.playerKnockedDownUntil = 0
    this.powerUp = undefined
    this.clearVial()
    this.guidedStep = undefined
    this.speedBoostUntil = 0
    this.exposedWeakPoint = undefined
  }

  update(dt: number, player: Point, dodge = false) {
    if (this.combat) this.combatSeconds += dt
    this.now += dt
    this.player = player

    if (!this.warden) {
      this.warden = this.ports.findWarden()
      if (!this.warden) return
      this.ports.onWardenReady()
      this.readyAt = this.now + 1.75
    }

    if (!this.warden.loaded()) return
    const elapsed = Math.min(dt, 0.12)
    const footfall = this.warden.advance(dt)
    if (footfall && this.combat && this.travel !== 'idle') {
      const near = clamp01(1 - distanceXZ(footfall, this.player) / 28)
      const chasing = this.travel === 'chase'
      const volume = (chasing ? 0.70 : 0.63) * (0.70 + near * 0.30)
      this.fx.sound('warden-stomp', ground(footfall), volume, true, undefined, chasing ? 0.94 : 1)
      this.wardenIronAccent('step', this.warden.chest)
    }
    if (this.phase === 'READY' && !this.reassembling && this.now >= this.readyAt && distanceXZ(center, this.player) < 25.6) {
      if (this.introSeen) this.openCards(1)
      else {
        this.phase = 'INTRO'
        this.setModal(true)
      }
    }
    this.updateJobs()

    if (this.combat && this.loadout) {
      const weapon = this.loadout.player
      this.updateVial(weapon)
      if (this.playerRecoveryRemaining === 0) {
        const stats = this.stats(weapon)
        const remaining = this.fireCooldown
        const aim = this.aim.update(this.now, this.warden, this.player, stats.range, remaining === 0,
          this.tutorialStep !== undefined || aimGuideVisible(stats.cooldown, remaining), this.weakPoint?.part)
        if (aim) this.fire(weapon, aim)
        if (dodge) this.dodge()
      }
      this.updateProjectiles(dt)
      if (this.combat) this.updateHazards()
      if (this.combat) {
        if (!this.tutorialStep) {
          this.updateCoins()
          this.updatePowerUp()
        }
        this.runWarden(elapsed)
      }
    }

    this.recoil = Math.max(0, this.recoil - elapsed * 7.5)
    this.lastPlayer = this.player
  }

  continueIntro(mode = this.mode) {
    if (this.phase !== 'INTRO') return
    this.introSeen = true
    this.mode = mode
    this.hp = this.maxHp
    this.openCards(1)
  }

  private openCards(stage: Stage) {
    this.phase = `SELECT_${stage}`
    this.cards = draw(stage === 1 ? this.opening : undefined, this.random)
    if (stage === 1) this.opening = this.cards
    this.choiceAt = this.now
    this.overheating = false
    this.flight = undefined
    this.setModal(true)
    // Keep deal cues for ranked clients that still use the original sequence.
    if (!this.ports.clientCardAudio) {
      for (let i = 0; i < this.cards.length; i++) {
        const start = legacyCardDeal.delay + i * legacyCardDeal.stagger
        this.later(start, () => this.fx.sound('card-flick', this.player, 0.36, true))
        this.later(start + legacyCardDeal.duration, () => this.fx.sound('card-land', this.player, 0.29, true))
      }
    }
    console.log('[BACKFIRE] ' + this.phase + ' deal ' + this.cards.join(','))
  }

  equip(slot: number) {
    const warden = this.warden
    if (!warden || !this.selecting || this.flight || !this.cards[slot]) return
    const next = assign(this.cards, slot)
    this.fx.sound('equip-latch', this.player, 0.57, true)
    const left = this.ports.project(warden.socket('L')), right = this.ports.project(warden.socket('R'))
    const rejected = [left, right]
    this.flight = { pick: slot, when: this.now, slots: this.cards.map((_, i) => i === slot ? { x: 0.5, y: 0.91 } : rejected.shift()!) }
    this.loadout = next
    const stage = this.stage
    this.later(0.17, () => this.fx.sound('fly', this.player, 0.38, true))
    this.later(0.48, () => {
      this.ports.equip(next.player)
      this.receiveArmor(warden, next, stage)
    })
  }

  private receiveArmor(warden: WardenMotion, loadout: ReturnType<typeof assign>, stage: Stage) {
    const duration = warden.receive(loadout.L, loadout.R)
    const latch = (side: Side) => {
      const at = warden.socket(side)
      this.fx.sparks(at, [1, 0.72, 0.25], 5, 0.48, 0.65)
      this.fx.sound('warden-armor-equip', at, side === 'L' ? 0.92 : 0.89, true, undefined, side === 'L' ? 1 : 0.95)
    }
    // Match the frame where each animated module meets its forearm.
    this.later(duration * 0.286, () => latch('L'))
    this.later(duration * 0.464, () => latch('R'))
    this.later(duration, () => {
      if (stage > 1) {
        const angry = warden.play('Angry', stage === 3 ? 1.43 : 1.23)
        this.fx.sound('warn', warden.chest, 0.48)
        this.overheating = true
        this.later(angry, () => this.beginFight(stage))
      } else this.beginFight(1)
    })
  }

  private beginFight(stage: Stage) {
    const pacing = wardenPacing[stage]
    this.phase = `FIGHT_${stage}`
    this.setModal(false)
    this.protectUntil = this.now + 1.5
    this.attackAt = this.now + pacing.firstAttack
    this.attackMotionUntil = 0
    this.cooldownUntil = 0
    this.clearVial()
    this.wardenShots = { flame: 0, ice: 0, rocket: 0, tesla: 0 }
    this.playerFrozenUntil = 0
    this.playerKnockedDownUntil = 0
    this.readyByWeapon = { flame: 0, ice: 0, rocket: 0, tesla: 0 }
    this.reactionUntil = 0
    this.dodgeUntil = 0
    this.attackKind = undefined
    this.repeats = 0
    this.firstStrike = true
    this.cooldownTaunted = false
    this.remainStill = 0
    this.travel = 'idle'
    this.nextPivotAt = 0
    this.nextStumbleAt = 0
    this.stumbleUntil = 0
    this.electric = 0
    if (stage === 1 && !this.tutorialStarted && this.shouldGuideFirstFight()) {
      this.tutorialStarted = true
      this.guidedStep = 'opening'
      this.warden!.play('Idle', 1, true)
    }

    console.log('[BACKFIRE] ' + this.phase + ' ' + JSON.stringify(this.loadout))
  }

  private reforge(stage: 2 | 3) {
    this.phase = stage === 2 ? 'REFORGE' : 'REFORGE_3'
    this.clearAttacks()
    this.setModal(true)
    this.ports.holster()

    const warden = this.warden!
    const duration = warden.play('Armor_Break', 1.12)
    this.fx.sound('warden-break', warden.chest, 0.90, true)
    // The left module falls first, then the right one hits the floor.
    this.later(duration * 0.35, () => this.fx.sound('warden-armor-drop', ground(warden.socket('L')), 0.93, true))
    this.later(duration * 0.44, () => this.fx.sound('warden-armor-drop', ground(warden.socket('R')), 0.85, true, undefined, 0.92))
    this.later(duration, () => {
      warden.strip()
      this.loadout = undefined
      this.openCards(stage)
    })
    console.log('[BACKFIRE] ' + this.phase + ' ' + this.hp.toFixed(2) + ' HP')
  }

  private finish(won: boolean, cause: string, weapon?: Weapon) {
    if (this.phase === 'RESULT') return
    const reached = this.stage
    this.clearAttacks()
    this.phase = 'RESULT'
    this.setModal(true)
    const rewards = roundRewards(won, this.hearts, Math.round(this.combatSeconds * 1000), this.hits, this.collectedCoins, this.mode)
    this.result = {
      won, cause, phase: reached, hits: this.hits, rewards,
      ...(won ? { finishingWeapon: weapon } : { defeatedBy: weapon })
    }
    this.coin = undefined
    this.ports.onFinish(rewards)
    this.ports.holster()
    this.fx.sound(won ? 'victory' : 'defeat', this.player, 0.58, true)
    this.finalOverlay = false
    if (won) {
      this.deathCount++
      const action = this.deathCount % 2 ? 'Death' : 'Death_Forward_Collapse'
      const warden = this.warden!
      const duration = warden.play(action)
      // Ground contact frames from the two 24 fps collapse clips.
      const floorContact = (action === 'Death' ? 58 : 68) / 24
      this.later(duration * 0.08, () => this.fx.sound('warden-break', warden.chest, 0.80, true, undefined, 0.86))
      this.later(floorContact, () => this.fx.sound('warden-collapse', ground(warden.chest), 0.95, true))
      this.later(duration, () => this.revealResult())
    } else {
      this.warden!.play('Idle', 1, true)
      this.revealResult()
    }
    console.log('[BACKFIRE] RESULT ' + JSON.stringify(this.result))
  }

  private revealResult() {
    this.resultAt = this.now
    this.finalOverlay = true
  }

  rematch(mode = this.mode, fresh?: { revive: boolean }) {
    const warden = this.warden ?? (fresh && this.ports.findWarden())
    if (!warden || (!fresh && !this.showResult)) return
    if (fresh) {
      this.warden = warden
      this.introSeen = true
      if (fresh.revive) this.deathCount = 1
    }
    const revive = fresh?.revive ?? this.result?.won
    this.clearAttacks()
    this.phase = 'READY'
    this.reassembling = true
    this.finalOverlay = false
    this.setModal(true)
    this.hits = 0
    this.combatSeconds = 0
    this.collectedCoins = 0
    this.repairClaimed = false
    this.repairPickup = undefined
    this.nextSpeedAt = speedRespawnSeconds
    this.coin = undefined
    this.nextCoinAt = 0
    this.hearts = playerHeartCount
    this.mode = mode
    this.hp = this.maxHp
    this.pulseUntil = 0
    this.flight = undefined
    this.result = undefined

    this.ports.returnToSpawn()
    const time = revive ? warden.play(this.deathCount % 2 ? 'Reassembly_Original_Death' : 'Reassembly') : 0.6
    this.later(time, () => {
      warden.strip()
      warden.resetPosition()
      this.loadout = undefined
      this.reassembling = false

      this.readyAt = this.now + 1.0
      this.setModal(false)
    })
  }

  private updateCoins() {
    if (!this.coin && this.now >= this.nextCoinAt) {
      const at = this.findPickupSpot(0.86, this.repairPickup?.at ?? this.powerUp?.at, this.vial?.at)
      if (at) this.coin = { id: this.collectedCoins, at }
    }
    const coin = this.coin
    if (!coin || distanceXZ(this.player, coin.at) > 1.25 || this.player.y > center.y + 2.1) return
    this.coin = undefined
    this.nextCoinAt = this.now + coinRespawnSeconds
    this.collectedCoins++
    this.ports.onCoinPicked(coin, this.collectedCoins)
    this.fx.sound('pickup-coin', coin.at, 0.50, true)
    this.fx.sparks(coin.at, [1, 0.81, 0.23], 5, 0.31, 0.55, 0.22)
  }

  private updatePowerUp() {
    const lethalNextHit = this.hearts <= wardenHeartsPerHit
    if (lethalNextHit && !this.repairClaimed) this.repairPickup ??= this.findPowerUpSpot('heart')
    if (this.repairPickup) this.powerUp = this.repairPickup
    else if (this.combatSeconds >= this.nextSpeedAt && this.powerUp?.kind !== 'speed') {
      this.powerUp = this.findPowerUpSpot('speed')
    }
    const pickup = this.powerUp
    if (!pickup || this.playerFreezeRemaining > 0 || this.player.y > center.y + 2.1 ||
      distanceXZ(this.player, pickup.at) > 1.25) return

    const repair = pickup.kind === 'heart'
    if (repair && this.hearts >= playerHeartCount) return
    this.powerUp = undefined
    if (repair) {
      this.hearts = Math.min(playerHeartCount, this.hearts + 1)
      this.repairClaimed = true
      this.repairPickup = undefined
    } else {
      this.speedBoostUntil = this.now + speedBoostSeconds
      this.nextSpeedAt = this.combatSeconds + speedRespawnSeconds
    }
    this.fx.sound(repair ? 'pickup-heart' : 'pickup-speed', pickup.at, 0.62, true)
    this.fx.sparks(pickup.at, repair ? [1, 0.25, 0.31] : [1, 0.46, 0.94], 8, 0.36, 0.86, 0.32)
  }

  private findPowerUpSpot(kind: PowerUpKind): PowerUpPickup | undefined {
    const at = this.findPickupSpot(1, this.coin?.at, this.vial?.at)
    if (at) return { kind, at }
  }

  private clearVial() {
    this.vial = undefined
    this.chargedWeapon = undefined
    this.normalShotsSinceVial = 0
  }

  private updateVial(weapon: Weapon) {
    if (!this.vial && this.tutorialStep === 'vial') {
      const at = this.tutorialVialSpot()
      if (at) this.vial = { weapon, at }
    } else if (!this.vial && !this.tutorialStep && this.normalShotsSinceVial === 2) {
      const at = this.findPickupSpot(0.86, this.coin?.at, this.repairPickup?.at ?? this.powerUp?.at)
      if (at) {
        this.vial = { weapon, at }
        this.normalShotsSinceVial = 0
      }
    }

    const vial = this.vial
    if (!vial || vial.weapon !== weapon || this.playerRecoveryRemaining > 0 ||
      this.player.y > center.y + 2.1 || distanceXZ(this.player, vial.at) > 1.25) return

    this.vial = undefined
    this.chargedWeapon = weapon
    if (this.tutorialStep === 'vial') this.guidedStep = 'ultimate'
    this.cooldownUntil = this.now
    this.ports.onVialPicked(vial)
    this.fx.sound('pickup-vial', vial.at, 0.56, true)
    this.fx.sparks(vial.at, weapons[weapon].tint, 8, 0.36, 0.86, 0.32)
  }

  private tutorialVialSpot() {
    const area = ((pickupFloorRadius - 2) / pickupFloorRadius) ** 2
    let nearest: Point | undefined
    let bestDistance = Infinity
    for (let i = 0; i < 16; i++) {
      const at = pickupFloorPoint((i + 0.5) / 16, area, 0.86)
      const distance = distanceXZ(this.player, at)
      if (distance < 10 || distance >= bestDistance || at.z > pickupBossGateLimitZ ||
        distanceXZ(this.warden!.basePosition, at) < 4.8) continue
      nearest = at
      bestDistance = distance
    }
    return nearest
  }

  private findPickupSpot(height: number, ...others: (Point | undefined)[]) {
    const start = this.random()
    let fallback: Point | undefined
    let bestPenalty = Infinity
    for (let i = 0; i < 24; i++) {
      const at = pickupFloorPoint(start + i / 24, this.random(), height)
      if (at.z > pickupBossGateLimitZ || others.some(other => other && distanceXZ(other, at) < 4)) continue
      const crowded = distanceXZ(this.player, at) < 3 || distanceXZ(this.warden!.basePosition, at) < 4.8
      const hazardous = this.hazards.some(hazard => contains(hazard.shape, at))
      const penalty = Number(crowded) + Number(hazardous) * 2
      if (penalty === 0) return at
      // Keep the pickups separated and let an emergency heart spawn even during a barrage.
      if (penalty < bestPenalty) {
        bestPenalty = penalty
        fallback = at
      }
    }
    return fallback
  }

  private dodge() {
    if (this.now < this.dodgeUntil) return
    this.ports.dodge()
    this.dodgeUntil = this.now + playerDash.cooldown
    this.fx.sound('dodge', this.player, 0.45)
    this.fx.sound('dash-grit', ground(this.player), 0.33)
    this.fx.sparks(ground(this.player), [0.79, 0.63, 0.5], 5, 0.42, 1.2, 0.2)
  }

  private fireStream(weapon: 'flame' | 'tesla', shot: Hover, ultimateHit?: UltimateHit, tutorialShot?: TutorialShot) {
    const { range, multiplier } = this.stats(weapon)
    const flame = weapon === 'flame'
    const ultimate = ultimateHit !== undefined
    const ticks = flame ? Array.from({ length: flameTickCount(ultimate) }, (_, i) => i * flameTickInterval) : [0, 0.15, 0.30, 0.46]
    const damageScale = ultimate ? playerUltimateDamageScale : 1
    // Spread the Flameburst hit damage across its longer ultimate stream.
    const tickMultiplier = multiplier * damageScale * (flame ? flameTickCount(false) / ticks.length : 1)
    let connected = false

    const strike = (i: number) => {
      if (this.playerFreezeRemaining > 0) return
      const target = i === 0 ? shot : this.aim.hover
      if (!target || target.status === 'blocked' || target.status === 'far') return
      const muzzle = this.ports.muzzle(target.at, this.player)
      this.muzzleFlashAt = this.now
      if (flame) {
        const last = i === ticks.length - 1
        this.fx.flameJet(muzzle, target.at, ultimate, last ? flameTickInterval : flameTickInterval + 0.10, undefined, range)
        if (this.combat) this.fx.igniteWarden(flameHitFlareSeconds)
        this.damageBoss(damage.flameTick * tickMultiplier, target.at, { weapon, playReaction: !connected, tutorialShot, ultimateHit })
        if (!ultimate && last && this.combat) {
          this.fx.sound('burn-tail-short', target.at, 0.48)
          this.later(0.27, () => this.damageBoss(damage.flameBurn * multiplier, this.warden!.chest,
            { weapon, playReaction: false, direct: false, tutorialShot }))
        }
      } else {
        const tint = weapons.tesla.tint
        this.fx.voltStrike(muzzle, target.at, ultimate)
        if (!connected) this.fx.sound(ultimate ? 'volt-tail' : 'volt-tail-short', target.at, ultimate ? 0.40 : 0.29)
        let hitDamage: number = damage.voltTick
        this.electric++
        if (this.electric >= 4) {
          this.electric = 0
          this.fx.sparks(target.at, tint, 8, 0.48, 1.36)
          hitDamage = damage.voltPop
        }
        this.damageBoss(hitDamage * tickMultiplier, target.at, { weapon, tint: 'volt', reactionGain: voltReactionGain, tutorialShot, ultimateHit })
      }
      if (!connected) {
        this.fx.sound('impact-' + weapon + (ultimate ? '-ultimate' : ''), target.at, ultimate ? 0.90 : 0.75, true)
        connected = true
      }
    }
    for (let i = 1; i < ticks.length; i++) this.later(ticks[i], () => strike(i))
    if (flame && ultimate) this.later(ticks.length * flameTickInterval, () => {
      if (!connected || !this.combat) return
      this.fx.igniteWarden(flameBurnSeconds)
      this.fx.sound('burn-tail', this.warden!.chest, 0.56)
      const burnTicks = 4
      const burnDamage = damage.flameBurn * multiplier * damageScale / burnTicks
      for (let tick = 1; tick <= burnTicks; tick++) {
        this.later(tick * flameBurnSeconds / burnTicks, () => this.damageBoss(burnDamage, this.warden!.chest,
          { weapon, playReaction: false, direct: false }))
      }
    })
    // The accepted shot delivers its first hit in this update.
    strike(0)
  }

  private fire(weapon: Weapon, shot: Hover) {
    if (shot.status !== 'ready' || this.now < this.cooldownUntil) return
    const ultimate = this.chargedWeapon === weapon
    const step = this.tutorialStep
    const tutorialShot: TutorialShot | undefined = !ultimate && step
      ? step === 'opening' ? 'opening' : 'followup'
      : undefined
    if (step === 'opening') this.guidedStep = 'weakPoint'
    if (ultimate) {
      this.chargedWeapon = undefined
      if (step === 'ultimate') {
        this.guidedStep = undefined
        this.attackAt = Math.max(this.attackAt, this.now + wardenPacing[1].firstAttack)
        this.ports.onTutorialComplete?.()
      }
    } else if (!step && !this.vial && this.normalShotsSinceVial < 2) this.normalShotsSinceVial++
    const stats = this.stats(weapon)
    this.cooldownUntil = this.now + stats.cooldown
    this.ports.onPlayerFire(shot.at)
    this.aim.hideGuide?.()
    this.muzzleFlashAt = this.now
    this.recoil = weapon === 'rocket' ? 1.0 : weapon === 'flame' ? 0.44 : 0.69
    const muzzle = this.ports.muzzle(shot.at, this.player)
    const tint = weapons[weapon].tint
    if (weapon !== 'rocket' || !ultimate) this.fx.sound('fire-' + weapon, muzzle, weapon === 'tesla' ? 0.96 : 0.84, true)
    this.fx.sparks(muzzle, tint, weapon === 'rocket' ? 8 : 5, 0.40, 0.45, 0.09)

    const ultimateHit = ultimate ? { weakPointBonus: stats.burstDamage * (playerUltimateWeakPointDamageScale - playerUltimateDamageScale) } : undefined
    const projectileDamage = stats.burstDamage * (ultimateHit ? playerUltimateDamageScale : 1)
    if (weapon === 'ice') {
      this.launchProjectile(weapon, muzzle, shot.at, projectileDamage, { freezing: ultimate, tutorialShot, ultimateHit })
    } else if (weapon === 'rocket') {
      if (!ultimate) {
        this.launchProjectile('rocket', muzzle, shot.at, projectileDamage, { tutorialShot })
        return
      }

      const aimedPart = this.weakPointAt(shot.at)?.part
      const targets = aimedPart && !salvoTargets.some(part => part === aimedPart)
        ? [salvoTargets[0], aimedPart, salvoTargets[2]] : salvoTargets
      for (const [index, targetPart] of targets.entries()) {
        const launch = () => {
          const warden = this.warden!
          const from = this.ports.muzzle(warden.chest, this.player)
          this.muzzleFlashAt = this.now
          this.recoil = 1
          this.fx.sound('fire-rocket-ultimate', from, 0.84, true)
          this.launchProjectile('rocket', from, salvoContact(warden, targetPart, from),
            projectileDamage / targets.length, { lane: salvoLanes[index], targetPart, ultimateHit })
        }
        if (index === 0) launch()
        else this.later(index * salvoInterval, launch)
      }
    } else this.fireStream(weapon, shot, ultimateHit, tutorialShot)
  }

  private launchProjectile(weapon: Projectile['weapon'], from: Point, to: Point, amount: number,
    { freezing = false, lane, targetPart, tutorialShot, ultimateHit }: {
      freezing?: boolean; lane?: number; targetPart?: WeakPointPart; tutorialShot?: TutorialShot; ultimateHit?: UltimateHit
    } = {}) {
    const distance = Vector3.distance(from, to)
    const duration = lane !== undefined ? salvoDuration : weapon === 'rocket' ? Math.max(0.45, distance / 16) : Math.max(0.12, distance / 64)
    const id = ++this.projectileId
    const flight = { from, to, duration, lane, targetPart }
    this.projectiles.push({ ...flight, id, weapon, freezing, damage: amount, position: from, time: 0, tutorialShot, ultimateHit })
    if (weapon === 'ice') this.fx.cryoLaunch(id, flight, freezing)
    else this.fx.missileLaunch(id, flight)
  }

  private updateProjectiles(dt: number) {
    // Use shorter collision steps for the fast Cryocannon arc during slow frames.
    const maxStep = this.projectiles.some(projectile => projectile.weapon === 'ice') ? 0.04 : 0.10
    while (dt > 0 && this.projectiles.length && this.combat) {
      const step = Math.min(dt, maxStep)
      this.advanceProjectiles(step)
      dt -= step
    }
  }

  private advanceProjectiles(dt: number) {
    const warden = this.warden!
    const volumes = this.projectiles.some(projectile => !projectile.targetPart) ? warden.hitVolumes() : []
    for (let i = this.projectiles.length - 1; i >= 0 && this.combat; i--) {
      const p = this.projectiles[i]
      p.time += dt
      const progress = clamp01(p.time / p.duration)
      if (p.targetPart) {
        if (progress < 1) continue
        const contact = salvoContact(warden, p.targetPart, p.from)
        this.projectiles.splice(i, 1)
        this.rocketImpact(p.damage, contact, p.ultimateHit)
        this.fx.missileImpact(p.id, contact, true, undefined, p.lane, 0, true, true)
        continue
      }
      const next = missilePoint(p, progress)
      const step = Vector3.subtract(next, p.position)
      const direction = Vector3.normalize(step)
      const first = Math.min(...volumes.map(v =>
        Vector3.distance(p.position, v.center) <= v.radius + 0.24 ? 0 : raySphere(p.position, direction, v.center, v.radius + 0.24)))
      const contact = first <= Vector3.length(step)
      const end = contact ? Vector3.add(p.position, Vector3.scale(direction, first)) : next
      p.position = end
      if (!contact && progress < 1) continue

      this.projectiles.splice(i, 1)
      const hit = contact || volumes.some(v => Vector3.distance(end, v.center) <= v.radius + (p.weapon === 'rocket' ? 0.9 : 0.8))
      if (p.weapon === 'rocket') {
        if (hit) this.rocketImpact(p.damage, end, p.ultimateHit, p.tutorialShot)
        this.fx.missileImpact(p.id, end, false)
      } else {
        if (hit) {
          this.damageBoss(p.damage, end, { weapon: p.weapon, pose: p.freezing ? 'Frozen' : 'Got_Hit', tint: 'ice',
            tutorialShot: p.tutorialShot, ultimateHit: p.ultimateHit })
        }
        this.cryoSplash(end, p.freezing, hit)
        const freeze = hit && p.freezing && this.combat
        if (freeze) this.fx.cryoImpact(p.id, ground(warden.basePosition), 'freeze', undefined, end)
        else this.fx.cryoImpact(p.id, end, hit ? 'body' : 'miss')
      }
    }
  }

  private rocketImpact(damage: number, at: Point, ultimateHit?: UltimateHit, tutorialShot?: TutorialShot) {
    this.damageBoss(damage, at, { weapon: 'rocket', reactionGain: rocketReactionGain, tutorialShot, ultimateHit })
    this.fx.sound(ultimateHit ? 'impact-rocket-ultimate' : 'impact-rocket', at, ultimateHit ? 0.95 : 0.94, true)
  }

  private cryoSplash(at: Point, ultimate: boolean, hit: boolean, cast?: number) {
    const cue = ultimate ? 'impact-ice-ultimate' : 'impact-ice'
    this.fx.sound(cue, at, ultimate ? 0.90 : hit ? 0.78 : 0.66, true, cast)
  }

  private weakPointAt(at: Point) {
    const weakPoint = this.weakPoint
    if (!weakPoint) return
    const volume = this.warden!.weakPointHitVolume(weakPoint.part)
    // Ranked aim validation allows a 0.4 m margin around the same hit volume.
    if (Vector3.distanceSquared(at, volume.center) <= (volume.radius + 0.4 + 1e-6) ** 2) return weakPoint
  }

  private damageBoss(damage: number, at: Point, { weapon, playReaction = true, pose = 'Got_Hit',
    tint = weapon === 'flame' || weapon === 'rocket' ? redBodyPulse : 'damage',
    direct = true, reactionGain = 1, tutorialShot, ultimateHit }: BossHit = {}) {
    if (!this.combat || damage <= 0) return
    if (direct && tutorialShot !== 'opening' && this.weakPointAt(at)) {
      if (ultimateHit) {
        // Ticks and projectiles from one ultimate share this bonus, so only the first weak-point hit adds it.
        damage += ultimateHit.weakPointBonus
        ultimateHit.weakPointBonus = 0
      } else damage *= weakPointDamageScale
      if (this.tutorialStep === 'weakPoint' && tutorialShot === 'followup') this.guidedStep = 'vial'
      if (playReaction) this.fx.sound('weak-hit', at, 0.62 * reactionGain, true)
      this.fx.sparks(at, [0.5, 1, 0.82], 6, 0.47, 0.94, 0.24)
    }
    const stage = this.stage
    const floor = wardenPhaseFloor(stage, this.maxHp)
    // A guided normal shot may still be in flight when the ultimate is fired.
    const canDamage = !this.tutorialStep && !tutorialShot
    if (canDamage) this.hp = Math.max(floor, this.hp - damage)
    this.pulseUntil = this.now + (tint === redBodyPulse ? 0.36 : 0.28)
    this.pulseTint = tint
    this.warden!.hitPulse(1, tint)
    const impactTint = tint === 'volt' ? weapons.tesla.tint : tint === 'ice' ? weapons.ice.tint : [1, 0.16, 0.08] as const
    this.fx.sparks(at, impactTint, 3, 0.42, 0.82, 0.20)
    if (canDamage && this.hp === floor) {
      if (stage === 3) this.finish(true, 'Iron Boss defeated', weapon ?? this.loadout?.player)
      else this.reforge(stage === 1 ? 2 : 3)
      return
    }
    const interrupted = direct && this.interruptWardenAttack()
    if ((playReaction || interrupted) && (interrupted || pose === 'Frozen' || this.now >= this.reactionUntil)) {
      this.playBossHitReaction(pose, at, reactionGain)
    }
  }

  private interruptWardenAttack() {
    const cast = this.activeCast
    const wasAnimating = this.now < this.attackMotionUntil
    this.attackMotionUntil = 0
    if (cast === undefined) return wasAnimating

    this.activeCast = undefined
    this.jobs = this.jobs.filter(job => job.cast !== cast)
    this.hazards = this.hazards.filter(hazard => {
      if (hazard.cast !== cast) return true
      this.recycleWarning(hazard)
      return false
    })
    this.fx.stopCast(cast)
    return true
  }

  private playBossHitReaction(pose: NonNullable<BossHit['pose']>, at: Point, reactionGain = 1) {
    if (pose === 'Frozen') {
      this.fx.sound('ice', this.warden!.chest, 0.42)
    } else {
      this.fx.sound('warden-hit-crack', at, 0.74 * reactionGain, true)
      this.wardenIronAccent('hit', at, undefined, reactionGain)
    }
    const length = pose === 'Frozen' ? this.warden!.freeze(cryoFreezeSeconds) : this.warden!.play(pose, 2.35)
    this.reactionUntil = this.now + length
    this.attackAt = Math.max(this.attackAt, this.reactionUntil + 0.10)
  }

  private damagePlayer(weapon: Weapon, freezing = false) {
    if (this.now < this.protectUntil) return false
    this.hearts = Math.max(0, this.hearts - wardenHeartsPerHit)
    this.hits++
    this.protectUntil = this.now + 1.5
    const defeated = this.hearts === 0
    if (defeated) {
      this.finish(false, 'Out of hearts', weapon)
    } else {
      this.fx.sound('hurt', this.player, 0.65)
      this.fx.sparks(point(this.player.x, this.player.y + 0.8, this.player.z), [1, 0.23, 0.14], 8, 0.38, 1.1)
      if (freezing) this.playerFrozenUntil = this.now + cryoFreezeSeconds
      this.playerKnockedDownUntil = this.playerFrozenUntil > this.now ? 0 : this.now + playerKnockdownSeconds
    }
    if (this.warden && (defeated ? weapon === 'rocket' : this.playerKnockedDownUntil > this.now)) {
      const shove = playerKnockback(this.player, this.warden.basePosition)
      if (shove) this.ports.onPlayerKnockback(shove.impulse, shove.reach)
    }
    this.aim.clear()
    return true
  }

  private addFields(fields: Field[], windup: number, cast: number, ultimate: boolean) {
    for (const f of fields) this.hazards.push({
      ...f, at: this.now + windup + f.delay,
      sprite: f.warningTail === null ? undefined : this.fx.acquireWarning(f.shape),
      hit: false, activated: false, cast, ultimate
    })
  }

  private recycleWarning(hazard: Hazard) {
    if (!hazard.sprite) return
    this.fx.recycleWarning(hazard.sprite)
    hazard.sprite = undefined
  }

  private updateHazards() {
    for (let i = this.hazards.length - 1; i >= 0 && this.combat; i--) {
      const h = this.hazards[i]
      const t = this.now - h.at
      if (t >= h.duration) {
        this.recycleWarning(h)
        this.hazards.splice(i, 1)
        continue
      }
      const live = t >= 0
      const shape = h.shape
      const warningVisible = h.warningTail !== null && t < h.warningTail
      if (h.sprite) {
        if (!warningVisible) this.recycleWarning(h)
        else {
          const pulse = 0.5 + 0.5 * Math.cos(2 * Math.PI * this.now / groundWarningPulseSeconds)
          const minimumOpacity = live ? 0.55 : 0.32
          const opacity = minimumOpacity + (1 - minimumOpacity) * pulse
          this.fx.ground(h.sprite, shape, groundWarningTint, opacity)
        }
      }
      if (!live) continue
      const impact = !h.activated
      if (impact) {
        h.activated = true
        const tint = weapons[h.type].tint
        if (shape.kind === 'disk') {
          const at = point(shape.at.x, shape.at.y + 0.5, shape.at.z)
          if (h.type === 'rocket') {
            this.fx.missileImpact(h.missileId ?? -1, shape.at, false, h.cast, undefined, shape.radius, h.ultimate)
          } else if (h.iceId !== undefined) this.fx.cryoImpact(h.iceId, shape.at, 'bloom', h.cast, undefined, shape.radius)
          else this.fx.sparks(at, tint, 7, shape.radius / 1.9, shape.radius, 0.45, h.cast)
        }
      }
      const rocketUltimate = h.ultimate && h.type === 'rocket'
      const canHit = h.warningTail !== null && (impact || (warningVisible && !h.freezing))
      if (!h.hit && canHit && contains(shape, this.player)) {
        h.hit = this.damagePlayer(h.type, h.freezing)
        if (h.hit && (h.type === 'flame' || h.type === 'tesla')) this.fx.playerHit(h.type)
        // Clearing the attack on defeat also clears its initial explosion.
        if (h.hit && !this.combat && h.type === 'rocket' && shape.kind === 'disk') {
          this.fx.missileImpact(-1, shape.at, false, h.cast, undefined, shape.radius, h.ultimate)
        }
        if (h.hit && h.type !== 'ice' && !rocketUltimate) {
          this.fx.sound('impact-' + h.type + (h.ultimate ? '-ultimate' : ''), this.player, h.ultimate ? 0.90 : 0.70, true, h.cast)
        }
        if (h.hit && h.type === 'flame' && this.combat) this.fx.sound('burn-tail-short', this.player, 0.48, false, h.cast)
      }
      if (impact && shape.kind === 'disk') {
        if (rocketUltimate && h.missileId !== undefined) this.fx.sound('impact-rocket-ultimate', shape.at, 0.95, true, h.cast)
        if (h.iceId !== undefined) this.cryoSplash(shape.at, h.ultimate, h.hit, h.cast)
      }
    }
  }

  private fireWarden(cast: number, side: Side, type: Weapon, fields: Field[], ultimate: boolean) {
    const from = this.warden!.socket(side, true)
    const tint = weapons[type].tint
    this.wardenIronAccent('attack', from, cast)
    this.fx.sparks(from, tint, 6, 1.2, 1.25, 0.18, cast)
    if (type === 'flame') {
      const field = fields[0]
      if (field.shape.kind !== 'cone') return
      this.fx.sound('fire-flame', from, ultimate ? 0.76 : 0.70, true, cast)
      const resume = this.warden!.pauseAttack()
      this.holdAttackPose(this.attackMotionUntil - this.now + field.duration)
      this.later(field.duration, resume)
      const { at, end } = field.shape
      this.fx.flameJet(point(at.x, from.y, at.z), point(end.x, end.y + 0.38, end.z), ultimate, field.duration, cast)
    } else if (type === 'tesla') {
      const lane = fields[0].shape
      if (lane.kind !== 'line') return
      this.fx.sound('fire-tesla', from, ultimate ? 0.76 : 0.70, true, cast)
      const { end } = lane
      this.fx.voltStrike(from, point(end.x, end.y + 0.8, end.z), ultimate, cast)
      this.fx.sound('volt-tail-short', end, ultimate ? 0.56 : 0.38, false, cast, ultimate ? 0.92 : 1.24)
    } else {
      const disks = fields.filter(f => f.shape.kind === 'disk')
      const salvo = type === 'rocket' && ultimate
      const launchFields = salvo ? disks : disks.slice(0, 1)
      this.holdAttackPose(Math.max(0, launchFields.length - 1) * salvoInterval)
      for (const [i, field] of launchFields.entries()) {
        const at = field.shape.at
        const delay = i * salvoInterval
        this.later(delay, () => {
          const hazard = this.hazards.find(h => h.cast === cast && h.shape === field.shape)
          if (!hazard || hazard.at <= this.now || hazard.shape.kind !== 'disk') return
          const muzzle = this.warden!.socket(side, true)
          const duration = hazard.at - this.now
          this.fx.sound(salvo ? 'fire-rocket-ultimate' : 'fire-' + type, muzzle, salvo ? 0.80 : 0.70, true, cast)
          if (type === 'rocket') {
            hazard.missileId = ++this.projectileId
            this.fx.missileLaunch(hazard.missileId, { from: muzzle, to: at, duration, trajectory: ultimate ? 'lob' : 'arc' }, cast)
          } else {
            hazard.iceId = ++this.projectileId
            this.fx.cryoLaunch(hazard.iceId, { from: muzzle, to: at, duration, side }, Boolean(field.freezing), cast)
          }
        }, cast)
      }
    }
  }

  private holdAttackPose(seconds: number) {
    this.attackMotionUntil = Math.max(this.attackMotionUntil, this.now + seconds)
  }

  private cast(side: Side, type: Weapon, target: Point) {
    const warden = this.warden!
    const pacing = wardenPacing[this.stage]
    const cooldownScale = wardenCooldownScale[this.mode]
    const windup = this.firstStrike ? pacing.firstWindup : pacing.windup
    warden.face(target, 0.18, 12)
    const origin = warden.socket(side)
    this.holdAttackPose(warden.attack(side, type, windup, target))
    const ultimate = this.wardenShots[type] === 2
    // Show the floor beneath the muzzle at the firing pose before the forearm swings into place.
    const fromMuzzle = type === 'flame' || type === 'tesla'
    const fieldOrigin = fromMuzzle ? warden.socket(side, true, type, windup) : origin
    const stats = this.armorStats(type)
    const fields = basicFields(type, fieldOrigin, target, stats.reach, ultimate, this.random)
    const cast = ++this.castCounter
    this.activeCast = cast
    this.addFields(fields, windup, cast, ultimate)
    this.readyByWeapon[type] = this.now + stats.cooldown * pacing.cooldown * cooldownScale
    this.firstStrike = false
    this.cooldownTaunted = false

    this.later(windup * 0.65, () => {
      this.wardenIronAccent('charge', warden.socket(side), cast)
      this.fx.sparks(warden.socket(side, true), weapons[type].tint, 6, 1.50, 1.2, 0.34, cast)
    }, cast)
    this.later(windup, () => {
      this.wardenShots[type] = (this.wardenShots[type] + 1) % 3
      this.fireWarden(cast, side, type, fields, ultimate)
    }, cast)

    const end = windup + Math.max(0.8, ...fields.map(f => f.delay + f.duration))
    this.later(end, () => {
      this.activeCast = undefined
      if (ultimate) {
        const part = weakPointParts[Math.floor(this.random() * weakPointParts.length)]
        this.exposedWeakPoint = { part, until: this.now + weakPointSeconds }
        const at = warden.weakPointHitVolume(part).center
        this.fx.sound('weak-open', at, 0.52)
        this.fx.sparks(at, [0.5, 1, 0.82], 5, 0.35, 0.64, 0.25)
      }
    }, cast)
    this.attackAt = this.now + end + pacing.recovery * cooldownScale
  }

  private runWarden(dt: number) {
    const warden = this.warden!, loadout = this.loadout!
    this.remainStill = distanceXZ(this.lastPlayer, this.player) < 0.035 ? this.remainStill + dt : 0
    if (warden.pivoting || this.now < this.attackMotionUntil || this.now < this.reactionUntil) {
      this.travel = 'idle'
      return
    }
    const pos = warden.basePosition
    const target = withinArena(this.player, 24.1)
    const distance = distanceXZ(pos, target)
    if (this.tutorialStep) {
      if (this.tutorialStep !== 'opening') {
        const facingTarget = warden.face(target, dt)
        const moved = facingTarget && distance > 6 && warden.step(target, Math.min(distance - 6, 3.25 * dt))
        this.travel = moved ? 'chase' : 'idle'
        warden.play(moved ? 'Chase_Run' : 'Idle', moved ? 0.8 : 1, true)
      }
      return
    }
    const stage = this.stage
    const { pace, approach } = wardenPacing[stage]
    const shortest = this.stats(loadout.player).range
    const turn = warden.headingError(target)
    if (distance >= 2 && Math.abs(turn) >= 78 && this.now >= this.nextPivotAt) {
      warden.startPivot(turn)
      this.travel = 'idle'
      this.stumbleUntil = 0
      this.nextPivotAt = this.now + 1.5
      return
    }
    const facingTarget = warden.face(target, dt)
    const modules = { L: this.armorStats(loadout.L), R: this.armorStats(loadout.R) }
    // Ground effects can outlast the firing pose. They still belong to the cast.
    const canAttack = facingTarget && this.activeCast === undefined && this.now >= this.attackAt
    const ready = (side: Side) => this.now >= this.readyByWeapon[loadout[side]]
    const clearOfFlameMuzzle = distance >= flameMuzzleClearance
    const inRange = (['L', 'R'] as const).filter(s => distance <= modules[s].reach &&
      (this.repeats < 2 || this.attackKind !== loadout[s]))
    const candidates = inRange.filter(s => ready(s) && (clearOfFlameMuzzle || loadout[s] !== 'flame'))
    if (canAttack && candidates.length) {
      const weighted = candidates.map(side => ({
        side, weight: loadout[side] === 'flame' ? distance < 10 ? 3 : 1 : loadout[side] === 'rocket' ? 2 : distance > 13 ? 3 : 1.3
      }))
      let pick = this.random() * weighted.reduce((n, s) => n + s.weight, 0)
      const side = weighted.find(s => (pick -= s.weight) <= 0)?.side ?? candidates[0]
      const type = loadout[side]
      this.repeats = this.attackKind === type ? this.repeats + 1 : 1
      this.attackKind = type
      this.cast(side, type, target)
      return
    }
    let goal = this.firstStrike ? shortest + 0.8 : approach
    if (!inRange.length && this.repeats >= 2) {
      const other = loadout.L === this.attackKind ? 'R' : 'L'
      goal = Math.min(goal, modules[other].reach - 2.0)
    }
    const waitingForAttack = this.activeCast !== undefined || this.now < this.attackAt || candidates.length === 0
    const holdGround = !this.firstStrike && this.remainStill >= 0.25 && waitingForAttack && inRange.length > 0
    const canStrafe = !holdGround && (!this.firstStrike || stage > 1)
    // At close range the braced muzzle can extend past the player. Make room before firing.
    const backUpForFlame = canAttack && !clearOfFlameMuzzle && candidates.length === 0 &&
      inRange.some(s => loadout[s] === 'flame' && ready(s))
    this.travel = backUpForFlame ? 'retreat' : wardenTravel(this.travel, distance, goal, canStrafe)
    if (this.travel !== 'chase') this.stumbleUntil = 0
    let moved = false
    if (this.travel === 'chase') {
      const remaining = distance - goal
      const speed = Math.min(5.0 * pace, 1.2 + remaining * 5)
      moved = warden.step(target, Math.min(remaining, speed * dt))
      if (moved) {
        if (stage === 3 && this.hp <= 35 && this.now >= this.nextStumbleAt) {
          this.stumbleUntil = this.now + warden.play('Damaged_Run', pace, true)
          this.nextStumbleAt = this.now + 3.5
        } else warden.play(this.now < this.stumbleUntil ? 'Damaged_Run' : 'Chase_Run', pace, true)
      }
    } else if (this.travel === 'retreat') {
      const away = Vector3.subtract(pos, target)
      const back = Vector3.add(pos, Vector3.scale(away, 2.7))
      const retreatDistance = backUpForFlame ? flameMuzzleClearance + 0.2 : 3.9
      const step = Math.min(retreatDistance - distance, dt * 2.0 * pace)
      moved = warden.step(back, step)
      if (!moved && backUpForFlame) {
        // At the wall, step sideways until the barrel has room.
        moved = warden.step(point(pos.x + away.z, pos.y, pos.z - away.x), dt * 2.0 * pace)
      }
      if (moved) warden.play('Combat_Patrol', 0.85, true)
    } else if (this.travel === 'strafe') {
      const radial = Vector3.subtract(pos, target)
      const angle = Math.min(0.2, dt * 1.85 * pace / Math.max(distance, 0.1))
      const x = radial.x * Math.cos(angle) - radial.z * Math.sin(angle)
      const z = radial.x * Math.sin(angle) + radial.z * Math.cos(angle)
      moved = warden.step(point(target.x + x, pos.y, target.z + z), dt * 1.85 * pace)
      if (moved) warden.play('Combat_Patrol', pace, true)
    }
    if (moved) return
    if (holdGround && !this.cooldownTaunted) {
      this.cooldownTaunted = true
      warden.play('Angry', 1.42)
    } else if (!holdGround || !warden.playingAngry) {
      warden.play('Idle', 1, true)
    }
  }

}
