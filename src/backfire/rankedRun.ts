import { Vector3 } from '@dcl/sdk/math'
import { Battle, BattleEffects } from './battle'
import type { Hover } from './aim'
import type { FieldSprite } from './fx'
import { hasCompletedTutorial, speedBoostScale, type Profile, type Rewards } from './progression'
import { arenaFloorY, arenaRecoveryRadius, center, distanceXZ, isBossMode, kinds, playerDash, playerRunSpeed, point, Point, raySphere, spawn, type BossMode } from './rules'
import type { ClientMessage, Effect, GroundEffect, ServerMessage, Snapshot } from './wire'
import { WardenMotion } from './wardenMotion'
import type { RankedProgressStore } from './rankedStore'

const baseMovementCredit = 2.5
const nowMs = () => (globalThis as { performance?: { now(): number } }).performance?.now() ?? Date.now()

const validPoint = (v: unknown): v is Point => Boolean(v && typeof v === 'object' &&
  ['x', 'y', 'z'].every(axis => Number.isFinite((v as Record<string, unknown>)[axis])))

class RemoteEffects implements BattleEffects {
  readonly events: Effect[] = []
  readonly fields = new Map<number, GroundEffect>()
  private nextId = 0

  acquireWarning(shape: GroundEffect['shape']): FieldSprite {
    return { entity: ++this.nextId as FieldSprite['entity'], kind: shape.kind, tint: '', billboard: false, visible: false }
  }
  recycleWarning(sprite: FieldSprite) { this.fields.delete(sprite.entity) }
  clear() { this.fields.clear(); this.events.push(['clear']) }
  stopCast(cast: number) { this.events.push(['stopCast', cast]) }
  ground(sprite: FieldSprite, shape: GroundEffect['shape'], tint: readonly number[], alpha: number) {
    this.fields.set(sprite.entity, { id: sprite.entity, shape, tint, alpha })
  }
  sound(...args: Parameters<BattleEffects['sound']>) { this.events.push(['sound', ...args]) }
  sparks(...args: Parameters<BattleEffects['sparks']>) { this.events.push(['sparks', ...args]) }
  voltStrike(...args: Parameters<BattleEffects['voltStrike']>) { this.events.push(['voltStrike', ...args]) }
  flameJet(...args: Parameters<BattleEffects['flameJet']>) { this.events.push(['flameJet', ...args]) }
  igniteWarden(duration: number) { this.events.push(['igniteWarden', duration]) }
  cryoLaunch(...args: Parameters<BattleEffects['cryoLaunch']>) { this.events.push(['cryoLaunch', ...args]) }
  cryoImpact(...args: Parameters<BattleEffects['cryoImpact']>) { this.events.push(['cryoImpact', ...args]) }
  missileLaunch(...args: Parameters<BattleEffects['missileLaunch']>) { this.events.push(['missileLaunch', ...args]) }
  missileImpact(...args: Parameters<BattleEffects['missileImpact']>) { this.events.push(['missileImpact', ...args]) }
  playerHit(...args: Parameters<BattleEffects['playerHit']>) { this.events.push(['playerHit', ...args]) }
}

type TargetSample = { camera: Point; at: Point; when: number }
type SoloSimulation = { time: () => number; random: () => number; finish: (rewards: Rewards) => void }

export class RankedRun {
  private readonly fx = new RemoteEffects()
  private readonly warden = new WardenMotion()
  private readonly battle: Battle
  private readonly aim = {
    hover: undefined as Hover | undefined,
    clear: () => { this.aim.hover = undefined; this.target = undefined; this.pendingShot = undefined },
    update: (_t: number, _w: WardenMotion, player: Point, range: number, ready: boolean) => {
      const shot = this.pendingShot
      this.pendingShot = undefined
      this.aim.hover = this.checkTarget(player, range, this.target)
      if (!ready || !shot) return
      return shot === this.target ? this.aim.hover : this.checkTarget(player, range, shot)
    }
  }
  private modal = false
  private runId: string
  private player = spawn
  private clock: number
  private target?: TargetSample
  private pendingShot?: TargetSample
  private dodgePending = false
  private movementCredit = baseMovementCredit
  private knockback?: { origin: Point; direction: Point; reach: number }
  private pending?: { id: string; rewards: Rewards; finishedAt: number }
  private tutorialSavePending = false
  private saving = false
  private buying = false
  private lastBoard = -1000
  private nextSave = 0
  private nextFrame = 0

  constructor(readonly wallet: string, private profile: Profile, private readonly repository: RankedProgressStore | undefined,
    private readonly send: (message: ServerMessage) => void, private readonly createRoundId: () => string,
    guidedFirstFight = false, private readonly solo?: SoloSimulation) {
    this.clock = this.sampleTime()
    this.runId = createRoundId()
    this.battle = new Battle({
      fx: this.fx, aim: this.aim, findWarden: () => this.warden, onWardenReady: () => {},
      clientCardAudio: this.solo !== undefined,
      setModal: value => { this.modal = value },
      project: () => ({ x: 0.5, y: 0.31 }),
      equip: weapon => { this.fx.events.push(['equip', weapon]) },
      onPlayerFire: target => { this.fx.events.push(['playerAttack', target]) },
      onPlayerKnockback: (impulse, reach) => {
        this.knockback = { origin: this.player, direction: Vector3.normalize(impulse), reach }
        this.movementCredit = Math.max(this.movementCredit, reach)
        this.fx.events.push(['playerKnockback', impulse])
      },
      holster: () => { this.fx.events.push(['holster']) },
      returnToSpawn: () => this.returnToSpawn(),
      dodge: () => {
        this.movementCredit = Math.min(baseMovementCredit + playerDash.movementCredit,
          this.movementCredit + playerDash.movementCredit)
      },
      muzzle: (target, player) => {
        const origin = point(player.x, player.y + 1.04, player.z)
        return Vector3.add(origin, Vector3.scale(Vector3.normalize(Vector3.subtract(target, origin)), 0.49))
      },
      onCoinPicked: (coin, count) => { this.fx.events.push(['coin', coin, count]) },
      onVialPicked: vial => { this.fx.events.push(['vialPickup', vial]) },
      onTutorialComplete: () => {
        if (this.solo) {
          this.profile = { ...this.profile, tutorialComplete: true }
          return
        }
        this.tutorialSavePending = true
        this.nextSave = 0
        void this.save()
      },
      onFinish: rewards => {
        if (this.solo) {
          this.solo.finish(rewards)
          return
        }
        if (!rewards.coins && !rewards.stars) return
        this.pending = { id: this.runId, rewards, finishedAt: Date.now() }
        this.nextSave = 0
        this.send({ type: 'settlement', pending: true })
        void this.save()
      }
    }, () => this.profile.levels, () => guidedFirstFight && !hasCompletedTutorial(this.profile), this.solo?.random)
    this.returnToSpawn()
    this.send({ type: 'profile', profile: this.profile })
  }

  resume() {
    this.send({ type: 'profile', profile: this.profile })
    this.send({ type: 'settlement', pending: this.pending !== undefined })
    this.send({ type: 'snapshot', frame: this.snapshot() })
  }

  get canRelease() { return !this.unsettled && !this.buying }

  get unsettled() { return this.pending !== undefined || this.tutorialSavePending }
  get tutorialComplete() { return hasCompletedTutorial(this.profile) }

  beginSoloRematch(bossMode: BossMode, revive: boolean) {
    if (!this.solo || this.battle.now !== 0 || (bossMode !== 'normal' && !this.tutorialComplete)) return
    this.battle.rematch(bossMode, { revive })
    this.publishSnapshot()
  }

  tick(step: number) {
    const now = this.sampleTime()
    const phase = this.battle.phase
    const speed = playerRunSpeed * (this.battle.speedBoostRemaining > 0 ? speedBoostScale : 1)
    const dashCredit = this.battle.dodgeCooldown > playerDash.cooldown - playerDash.creditWindow
      ? playerDash.movementCredit : 0
    const knockbackReach = this.battle.playerRecoveryRemaining > 0 ? this.knockback?.reach ?? 0 : 0
    this.movementCredit = Math.min(Math.max(baseMovementCredit + dashCredit, knockbackReach), this.movementCredit + step * speed)
    this.battle.update(step, this.player, this.dodgePending)
    this.dodgePending = false
    if (this.unsettled && now >= this.nextSave) void this.save()
    // Actions need an immediate response. Idle animation still uses the normal cadence.
    if (this.solo || now >= this.nextFrame || this.battle.phase !== phase || this.fx.events.some(event =>
      event[0] === 'playerAttack' || (event[0] === 'sound' && event[1].startsWith('pickup-')))) {
      this.publishSnapshot(now)
    }
    this.clock = now
  }

  handle(message: ClientMessage) {
    switch (message.type) {
      case 'position':
        this.move(message.at)
        return
      case 'target':
        if (!this.battle.combat || this.battle.playerRecoveryRemaining > 0 || !validPoint(message.camera) || !validPoint(message.at)) return
        this.target = { camera: message.camera, at: message.at, when: this.sampleTime() }
        if (message.fire === true) this.pendingShot ??= this.target
        return
      case 'targetClear':
        this.target = undefined
        this.aim.hover = undefined
        return
      case 'dodge': this.dodgePending = this.battle.combat && this.battle.playerRecoveryRemaining === 0; return
      case 'continueIntro':
        if (message.bossMode !== undefined &&
          (!isBossMode(message.bossMode) || !hasCompletedTutorial(this.profile))) return
        if (this.battle.phase !== 'INTRO') return
        this.battle.continueIntro(message.bossMode)
        this.publishSnapshot()
        return
      case 'equip':
        if (!Number.isInteger(message.slot) || message.slot < 0 || message.slot > 2 || this.battle.flight) return
        this.battle.equip(message.slot)
        if (this.battle.flight) this.publishSnapshot()
        return
      case 'rematch':
        if (message.bossMode !== undefined && !isBossMode(message.bossMode)) return
        if (this.battle.showResult && !this.unsettled && !this.buying) {
          this.runId = this.createRoundId()
          this.battle.rematch(message.bossMode)
        }
        return
      case 'leaderboard':
        if (this.clock - this.lastBoard < 500) return
        this.lastBoard = this.clock
        void this.loadBoard()
        return
      case 'upgrade':
        if ((this.battle.showResult || (this.battle.phase === 'INTRO' && hasCompletedTutorial(this.profile))) &&
          !this.unsettled && !this.buying &&
          kinds.includes(message.weapon) && Number.isInteger(message.expectedLevel)) {
          void this.buy(message.weapon, message.expectedLevel)
        } else this.send({ type: 'upgrade', profile: this.profile, bought: false })
    }
  }

  private sampleTime() { return this.solo ? this.solo.time() : nowMs() }

  private publishSnapshot(now = this.sampleTime()) {
    this.nextFrame = now + 48
    this.send({ type: 'snapshot', frame: this.snapshot() })
  }

  private snapshot(): Snapshot {
    const b = this.battle
    return {
      now: b.now, phase: b.phase, modal: this.modal, hp: b.hp, bossMode: b.bossMode, hearts: b.hearts, cards: b.cards,
      choiceAt: b.choiceAt, flight: b.flight && { pick: b.flight.pick, when: b.flight.when },
      loadout: b.loadout, overheating: b.overheating, showResult: b.showResult, result: b.result, resultAt: b.resultAt,
      playerFreezeRemaining: b.playerFreezeRemaining,
      powerUp: b.powerUp, speedBoostRemaining: b.speedBoostRemaining, weakPoint: b.weakPoint,
      vial: b.vial, ultimateReady: b.ultimateReady, tutorialStep: b.tutorialStep,
      rocketUltimate: b.rocketUltimate, fireCooldown: b.fireCooldown, cooldown: b.cooldown, dodgeReady: b.dodgeCooldown <= 0,
      flash: b.flash, flashTint: b.flashTint, flashAt: b.flashAt, recoil: b.kick,
      pose: this.warden.frame(), coin: b.coin, collectedCoins: b.collectedCoins, ground: [...this.fx.fields.values()], effects: this.fx.events.splice(0)
    }
  }

  private returnToSpawn() {
    this.player = spawn
    this.movementCredit = baseMovementCredit
    this.knockback = undefined
    this.fx.events.push(['respawn'])
  }

  updateObservedPosition(next: Point) {
    // Decentraland supplies this Transform. An intermittent update can cover several metres.
    if (!this.canAcceptPosition(next)) return false
    this.player = point(next.x, next.y, next.z)
    return true
  }

  updateReportedPosition(next: Point) {
    // Recover from missed samples without moving farther than the server's movement budget.
    this.move(next, true)
  }

  private canAcceptPosition(next: Point) {
    return validPoint(next) && !this.modal && this.battle.playerFreezeRemaining === 0 &&
      next.y >= arenaFloorY - 0.05 && next.y <= center.y + 3.4 && distanceXZ(next, center) <= arenaRecoveryRadius
  }

  private move(next: Point, reconcile = false) {
    if (!this.canAcceptPosition(next)) return
    if (this.battle.playerRecoveryRemaining > 0) {
      const shove = this.knockback
      if (!shove) return
      const x = next.x - shove.origin.x
      const z = next.z - shove.origin.z
      const forward = x * shove.direction.x + z * shove.direction.z
      const sideways = x * shove.direction.z - z * shove.direction.x
      // Keep the existing movement budget and allow some deflection from collisions.
      if (forward < -0.35 || forward > shove.reach + 0.45 || Math.abs(sideways) > 0.7) return
    }
    const distance = distanceXZ(this.player, next)
    if (distance > this.movementCredit) {
      if (!reconcile) return
      this.player = Vector3.lerp(this.player, next, this.movementCredit / distance)
      this.movementCredit = 0
    } else {
      this.player = point(next.x, next.y, next.z)
      this.movementCredit -= distance
    }
  }

  private checkTarget(player: Point, range: number, target: TargetSample | undefined): Hover | undefined {
    if (!target || this.sampleTime() - target.when > 280 || distanceXZ(player, center) > 26.5) return
    const { at, camera } = target
    if (Vector3.distance(player, camera) > 80 || camera.y < arenaFloorY ||
      distanceXZ(player, at) > range + 0.45 || distanceXZ(at, center) > 26.5) return
    const ray = Vector3.normalize(Vector3.subtract(at, camera))
    const volumes = this.warden.hitVolumes()
    const aimDepth = Vector3.distance(camera, at)
    const firstHit = (padding: number) =>
      Math.min(...volumes.map(volume => raySphere(camera, ray, volume.center, volume.radius + padding)))
    const withinShot = (hit: number, tolerance: number) => {
      if (!Number.isFinite(hit) || Math.abs(hit - aimDepth) > tolerance) return false
      const verified = Vector3.add(camera, Vector3.scale(ray, hit))
      // Both endpoints stay in the arena interior, inside the gates and fences.
      return verified.y >= arenaFloorY + 0.06 && distanceXZ(verified, center) <= 26.5 &&
        distanceXZ(player, verified) <= range + 0.45
    }
    // Padding can pull a nearby limb in front of the surface the reticle actually hit.
    if (!withinShot(firstHit(0.4), 1.7) && !withinShot(firstHit(0), 0.45)) return
    return { at, source: point(player.x, player.y + 0.88, player.z), status: 'ready' }
  }

  private async save() {
    if (!this.repository || !this.unsettled || this.saving) return
    const pending = this.pending
    this.saving = true
    try {
      if (this.tutorialSavePending) {
        await this.repository.completeTutorial(this.wallet)
        this.profile = { ...this.profile, tutorialComplete: true }
        this.tutorialSavePending = false
      }
      if (pending) {
        this.profile = await this.repository.settle(this.wallet, pending.id, pending.rewards, pending.finishedAt)
        this.pending = undefined
      }
      this.send({ type: 'profile', profile: this.profile })
      if (pending) this.send({ type: 'settlement', pending: false })
    } catch (error) {
      console.error('BACKFIRE progress save failed', pending?.id ?? 'tutorial', error instanceof Error ? error.message : 'unknown error')
      this.nextSave = nowMs() + 2000
    } finally {
      this.saving = false
    }
  }

  private async buy(weapon: Parameters<RankedProgressStore['upgrade']>[1], expectedLevel: number) {
    if (!this.repository) return
    this.buying = true
    try {
      const outcome = await this.repository.upgrade(this.wallet, weapon, expectedLevel)
      this.profile = outcome.profile
      this.send({ type: 'upgrade', ...outcome })
    } catch {
      this.send({ type: 'error', message: 'Upgrade could not be saved. Try again.' })
    } finally {
      this.buying = false
    }
  }

  private async loadBoard() {
    if (!this.repository) return
    try {
      this.send({ type: 'leaderboard', board: await this.repository.leaderboard(this.wallet) })
    } catch {
      this.send({ type: 'error', message: 'Leaderboard unavailable' })
    }
  }
}
