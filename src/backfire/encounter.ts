import {
  MainCamera, VirtualCamera,
  AvatarLocomotionSettings, EngineInfo, engine, InputAction, inputSystem, InputModifier, ParticleSystem, Physics, PointerEventType,
  PointerLock, Transform, UiCanvasInformation, type Entity
} from '@dcl/sdk/ecs'
import { Quaternion, Vector3 } from '@dcl/sdk/math'
import { isMobile } from '@dcl/sdk/platform'
import { movePlayerTo } from '~system/RestrictedActions'
import {
  clearPlayerDefeat, clearPlayerWeapon, equipPlayerWeapon, getAimedPlayerMuzzle, getWeaponMuzzle,
  playerDefeatReactions, playerDefeatSeconds, playerIsDown, playPlayerDefeat, playPlayerKnockdown, playPlayerWeaponRecoil, preparePlayerDefeat,
  readyPlayerWeapon, setWeaponRecoil, type PlayerDefeatPlayback
} from '../playerWeapons'
import { Aim } from './aim'
import { ArenaAudio, introTransitionCue, introTransitionSeconds, type UiCue } from './audio'
import { Battle, Flight } from './battle'
import { defeatDepths, defeatGroundLevel } from './defeatGround'
import { FX, FieldSprite } from './fx'
import { PickupVisual } from './pickupVisual'
import { Progression } from './progressClient'
import { CoinPickup, pickupFlightSeconds, playerStats, PowerUpKind, PowerUpPickup, speedBoostScale, VialPickup } from './progression'
import {
  aimGuideVisible, arenaRecoveryRadius, bossHpByMode, cardDealTiming, center, clamp01, distanceXZ, isFight, isSelection, phaseStage, playerDash, playerJogSpeed, playerKnockdownSeconds, playerRunSpeed, point, Point, spawn,
  wardenHeartHalves, Weapon, weapons, type BossMode, type Phase
} from './rules'
import { Warden } from './warden'
import { StartupAssets } from './startupAssets'
import { TutorialTrail } from './tutorialTrail'
import type { HitPulseTint } from './wardenMotion'
import type { Effect, Snapshot } from './wire'

export type PickupFlight = { x: number; y: number; when: number }

const firingPoseSeconds = 0.8
const aimReleaseSeconds = 0.15
const movementPoseGrace = 0.12
const movementSampleMaxSpeed = playerRunSpeed * speedBoostScale + 3
const defeatIceHoldSeconds = 36 / 30
const defeatLandingShakeSeconds = 0.34
const defeatPlaybackGraceSeconds = 0.85
const defeatStartTimeout = 4.5
// Godot rate-limits emotes for half a second, including the last armed pose.
const mobileDefeatEmoteSpacing = 0.60
const defeatStillSeconds = 0.18
const defeatMotionThresholdSquared = 0.014 ** 2
const defeatHoldLeadSeconds = 0.35
const defeatRetrySeconds = 0.30
const maxDefeatPoseWaitSeconds = 2 * playerDefeatSeconds + 2
const resultFocusSeconds = 0.22
const resultShotSeconds = 4.2
const resultOrbitAngle = Math.PI / 8
const resultOrbitSeconds = 36
const resultOrbitRampSeconds = 2.8
const resultCameraArenaRadius = 23.6
const resultStarDelay = 0.54
const resultStarInterval = 0.44
export const resultStarDropSeconds = 0.24
export const resultStarSettleSeconds = 0.34

export function resultStarImpactAt(slot: number) {
  return resultStarDelay + slot * resultStarInterval + resultStarDropSeconds
}
const resultLetterboxRevealSeconds = 0.62
const playerResultCameraDistance = 3.9
const bossResultCameraDistance = 19.6
const bossResultCameraPullback = 1.8
const bossCollapseShakeSeconds = 0.65
const bossHeartHeight = 12.8
const dustSpacing = 0.58
const dustMinSpeed = 0.25
const arenaMusicRadius = 40
const reforgeVoiceDelay = 0.22
const startupOpeningSeconds = 1.15
const startupCameraWaitSeconds = 3
const introFullscreenLeadSeconds = 0.2
const furnaceTexture = 'assets/backfire/fx/gate-flames.png'
const cardSpinCueSeconds = 0.90
const movementActions = [InputAction.IA_FORWARD, InputAction.IA_LEFT, InputAction.IA_BACKWARD, InputAction.IA_RIGHT]

type ResultView = {
  startedAt: number
  direction: Point
  orbitSign: number
  focus: Point
  previousCamera?: Entity
  voiceEndsAt?: number
  shownAt?: number
  defeatStartedAt?: number
  defeatGroundLevel?: number
  defeatImpactAt?: number
  defeatMotionAt?: number
  defeatPlayback?: { clip: PlayerDefeatPlayback; requestedAt: number; acceptedAt?: number; startConfirmed?: boolean; attempts: number }
  defeatSettled?: boolean
  nextStar: number
}

function turnResultView(direction: Point, angle: number): Point {
  const cos = Math.cos(angle), sin = Math.sin(angle)
  return point(direction.x * cos + direction.z * sin, 0, direction.z * cos - direction.x * sin)
}

export class Encounter {
  readonly progress = new Progression()
  private readonly audio = new ArenaAudio()
  private readonly startupAssets = new StartupAssets()
  private readonly fx = new FX(name => {
    this.audio.cue(name)
    if (name === 'warden-collapse') this.bossCollapseAt = this.elapsed
    if (name === 'pickup-heart' || name === 'pickup-speed') {
      this.powerUpNotice = { kind: name === 'pickup-heart' ? 'heart' : 'speed', when: this.elapsed }
    }
  }, path => this.startupAssets.imageReady(path))
  learnOpen = false
  private readonly aim = new Aim(() => !this.learnOpen && (!isMobile() || this.canUseTouchControls))
  private readonly muzzleFlash = this.fx.sprite()
  private readonly coinVisual = new PickupVisual('coin')
  private readonly vialVisual = new PickupVisual('flame')
  private readonly powerUpVisuals = {
    heart: new PickupVisual('heart'),
    speed: new PickupVisual('speed')
  }
  private shownPowerUp?: PowerUpKind
  private speedApplied?: boolean
  private normalWalkSpeed?: number
  private coinPosition?: { id: number; at: Point }
  coinFlight?: PickupFlight
  vialFlight?: PickupFlight & { weapon: Weapon }
  powerUpNotice?: { kind: PowerUpKind; when: number }
  private vialChargeAt?: number
  private lastUpgradeSoundAt = -1
  private vialPosition?: { pickup: VialPickup; center: Point }
  private readonly tutorialTrail = new TutorialTrail()
  private readonly fields = new Map<number, FieldSprite>()
  private readonly battle: Battle
  private startup?: StartupAssets = this.startupAssets
  private readonly startupBeganAt = Date.now()
  private startupReadyLogged = false
  private startupOpeningAt?: number
  private startupCameraRequestedAt?: number
  private introCamera?: Entity
  private introFramed = false
  private introTauntStarted = false
  private introTransitionEnd?: number
  private storyPhase?: Phase
  private reforgeVoiceAt?: number
  private resultCamera?: Entity
  private resultView?: ResultView
  private bossCollapseAt = -Infinity
  private furnaceExtinguished = false
  private furnaceEmitters?: { entity: Entity; active?: boolean }[]
  private warden?: Warden
  private cardDeal?: { choiceAt: number; startedAt: number; nextCue: number }
  private nextSpawnRecoveryAt = 0
  private avatar: Point = spawn
  private lastPlayer: Point = spawn
  private movingUntil = 0
  tutorialMoved = false
  tutorialFollowupAge?: number
  private distanceToNextDust = 0
  private dashDustUntil = 0
  private lastDustMotion = -Infinity
  private dustSide = 1
  private camera: Point = point(center.x + 31, center.y + 32, center.z - 28)
  private elapsed = 0
  private nextPositionSampleAt = 0
  private nextAimSampleAt = 0
  private lastPositionReport?: { at: Point; when: number }
  private sentTarget = false
  private modal = false
  private inputMode: 'free' | 'modal' | 'frozen' = 'free'
  private frameAt = 0
  private pointerReady = false
  private recoilEndsAt?: number
  private previousBossHp?: number
  private previousPlayerHearts?: number
  private knockdownEndsAt = 0
  private defeated = false
  private firingPose?: { target: Point; until: number }
  private remote?: Snapshot
  private projectedFlight?: Flight & { startedAt: number }

  constructor(private readonly arenaCamera: Entity) {
    this.battle = new Battle({
      fx: this.fx,
      clientCardAudio: true,
      aim: this.aim,
      findWarden: () => this.warden,
      onWardenReady: () => this.unlockPointer(),
      onPlayerFire: target => this.playPlayerAttack(target),
      onPlayerKnockback: impulse => Physics.applyImpulseToPlayer(impulse),
      setModal: value => { this.modal = value },
      project: p => this.screen(p),
      equip: equipPlayerWeapon,
      holster: clearPlayerWeapon,
      returnToSpawn: () => this.returnToSpawn(),
      dodge: () => this.dodge(),
      muzzle: target => this.playerMuzzle(target),
      onCoinPicked: coin => this.animateCoinPickup(coin),
      onVialPicked: vial => this.animateVialPickup(vial),
      onTutorialComplete: () => this.progress.completePracticeTutorial(),
      onFinish: reward => this.progress.practiceFinish(reward)
    }, () => this.progress.profile.levels, () => !this.progress.tutorialComplete)
    preparePlayerDefeat()
    this.progress.start()
  }

  get now() { return this.remote?.now ?? this.battle.now }
  get uiTime() { return this.elapsed }
  get cardDealAge() { return this.cardDeal ? this.elapsed - this.cardDeal.startedAt : 0 }
  get startupProgress() { return this.startup?.progress }
  startupImageReady(path: string) { return this.startupAssets.imageReady(path) }
  get startupReady() {
    if (this.startup?.done !== true || this.progress.starting ||
      this.phase !== 'INTRO' || this.warden?.loaded() !== true || this.startupCameraRequestedAt === undefined) return false
    // A missing camera pose update must not hold the player on a full loading bar.
    return this.introCameraSettled() || this.elapsed - this.startupCameraRequestedAt >= startupCameraWaitSeconds
  }
  get startupOpeningProgress() {
    if (this.startupOpeningAt === undefined) return
    return clamp01((this.elapsed - this.startupOpeningAt) / startupOpeningSeconds)
  }
  get introSubtitle() { return this.audio.introSubtitle }
  get showWelcome() { return this.welcomeAge !== undefined }
  get welcomeAge() {
    const end = this.introTransitionEnd
    if (this.phase !== 'INTRO' || !this.progress.tutorialComplete || end === undefined || this.elapsed < end) return
    return this.elapsed - end
  }
  get introRevealProgress() {
    const end = this.introTransitionEnd
    if (end === undefined) return 0
    if (end === Infinity) return 1
    const transitionAge = this.elapsed - (end - introTransitionSeconds)
    return clamp01(transitionAge / (introTransitionSeconds - introFullscreenLeadSeconds))
  }
  get collectedCoins() { return this.remote?.collectedCoins ?? this.battle.collectedCoins }
  get combat() { return isFight(this.phase) }
  get canUseTouchControls() {
    return (this.combat || this.phase === 'READY') && !this.startup && !this.modal &&
      !this.progress.starting && !this.learnOpen && !this.progress.menu
  }
  get aimingReticle() {
    if (isMobile() && (!this.combat || !this.canUseTouchControls || this.playerRecoveryRemaining > 0)) return undefined
    return this.aim.reticle
  }
  get aimStatus() { return this.aim.hover?.status }
  get rejectedShotStatus() { return this.aim.rejectedShotStatus }
  get tutorialStep() { return this.remote ? this.remote.tutorialStep : this.battle.tutorialStep }
  get tutorialPlayerAnchor() {
    return this.screen(point(this.avatar.x, this.avatar.y + 0.85, this.avatar.z))
  }
  get selecting() { return isSelection(this.phase) }
  get stage() { return phaseStage(this.phase, this.result?.phase) }
  get phase() { return this.remote?.phase ?? this.battle.phase }
  get showResult() { return this.phase === 'RESULT' && this.resultView?.shownAt !== undefined }
  get result() { return this.remote ? this.remote.result : this.battle.result }
  get resultOcclusionFocus() { return this.resultView && this.result?.won ? this.warden?.chest : undefined }
  get resultAge() { return this.elapsed - (this.resultView?.shownAt ?? this.elapsed) }
  get resultRevealProgress() {
    const view = this.resultView
    if (!view) return
    const progress = clamp01(this.resultAge / resultLetterboxRevealSeconds)
    if (progress < 1) return progress
  }
  get cards() { return this.remote?.cards ?? this.battle.cards }
  get choiceAt() { return this.remote?.choiceAt ?? this.battle.choiceAt }
  get loadout() { return this.remote ? this.remote.loadout : this.battle.loadout }
  get flight() { return this.remote ? this.projectedFlight : this.battle.flight }
  get cardFlightAge() {
    if (this.projectedFlight) return this.elapsed - this.projectedFlight.startedAt
    return this.battle.flight ? this.battle.now - this.battle.flight.when : 0
  }
  private get playerFreezeRemaining() {
    return this.remote
      ? Math.max(0, (this.remote.playerFreezeRemaining ?? 0) - (this.elapsed - this.frameAt))
      : this.battle.playerFreezeRemaining
  }
  private get playerRecoveryRemaining() {
    return Math.max(this.playerFreezeRemaining, this.knockdownEndsAt - this.elapsed)
  }
  private get playerMoving() { return this.elapsed < this.movingUntil && this.playerRecoveryRemaining === 0 }
  get ultimateReady() { return this.remote ? this.remote.ultimateReady ?? false : this.battle.ultimateReady }
  get fireCooldown() { return Math.max(this.remote?.fireCooldown ?? this.battle.fireCooldown, this.playerRecoveryRemaining) }
  get cooldown() { return this.remote?.cooldown ?? this.battle.cooldown }

  stats(weapon: Weapon) { return playerStats(weapon, this.progress.combatLevels[weapon]) }

  private showIntroCamera() {
    const camera = this.introCamera ??= engine.addEntity()
    const boss = this.warden!.basePosition
    const position = Vector3.add(boss, point(0.06, 9.32, -11.15))
    const focus = Vector3.add(boss, point(0.06, 8.92, 0))
    Transform.createOrReplace(camera, { position, rotation: Quaternion.fromLookAt(position, focus) })
    VirtualCamera.createOrReplace(camera, { fov: 58 })
    MainCamera.createOrReplace(engine.CameraEntity, { virtualCameraEntity: camera })
  }

  private introCameraSettled() {
    if (this.introCamera === undefined ||
      MainCamera.getOrNull(engine.CameraEntity)?.virtualCameraEntity !== this.introCamera) return false
    const view = Transform.getOrNull(engine.CameraEntity)
    const target = Transform.getOrNull(this.introCamera)
    return !!view && !!target && Vector3.distanceSquared(view.position, target.position) < 0.3 ** 2
      && Math.abs(Quaternion.dot(view.rotation, target.rotation)) > 0.999
  }

  private showArenaCamera() {
    if (VirtualCamera.has(this.arenaCamera)) {
      MainCamera.createOrReplace(engine.CameraEntity, { virtualCameraEntity: this.arenaCamera })
    } else {
      const camera = MainCamera.getMutableOrNull(engine.CameraEntity)
      if (camera && camera.virtualCameraEntity === this.introCamera) camera.virtualCameraEntity = undefined
    }
  }

  private resetIntro() {
    if (this.introFramed && MainCamera.getOrNull(engine.CameraEntity)?.virtualCameraEntity === this.introCamera) {
      this.showArenaCamera()
      if (this.introTauntStarted) this.warden?.play('Idle', 1, true)
    }
    this.introFramed = false
    this.introTauntStarted = false
    this.introTransitionEnd = undefined
  }

  private beginIntroTransition() {
    this.audio.leaveIntro()
    this.warden?.play('Idle', 1, true)
    this.fx.sound(introTransitionCue, this.avatar, 1, true)
    this.showArenaCamera()
    // Let the camera cue finish before the first card flick.
    this.introTransitionEnd = this.elapsed + introTransitionSeconds
  }

  playUiSound(cue: UiCue) {
    this.audio.playUi(cue)
  }

  equip(slot: number) {
    if (this.progress.menu || this.learnOpen) return
    this.playUiSound('click')
    if (this.remote) this.progress.send({ type: 'equip', slot })
    else this.battle.equip(slot)
  }

  rematch() {
    if (!this.showResult || this.progress.buying || this.audio.rematchVoicePlaying) return
    const bossMode = this.progress.bossMode
    if (this.remote && !this.progress.send({ type: 'rematch', bossMode })) return
    this.progress.menu = undefined
    this.lastPositionReport = undefined
    this.sentTarget = false
    this.coinFlight = undefined
    this.vialFlight = undefined
    this.vialChargeAt = undefined
    if (!this.remote) this.battle.rematch(bossMode)
    this.audio.playStoryVoice('rematch')
  }

  confirmStartup() {
    if (!this.startupReady || this.startupOpeningAt !== undefined) return
    if (!this.introCameraSettled()) this.showIntroCamera()
    this.startupOpeningAt = this.elapsed
  }

  playFromWelcome() {
    if (!this.showWelcome || this.progress.menu || this.progress.buying) return
    this.continueIntro(this.progress.bossMode)
  }

  toggleLearn() {
    this.learnOpen = !this.learnOpen
    this.aim.clear()
  }

  update(dt: number) {
    this.warden ??= Warden.find()
    this.startupAssets.update(dt)
    if (this.startup) {
      this.audio.setLoadingScreenVisible(EngineInfo.getOrNull(engine.RootEntity)?.sceneHidden === false)
    }
    const avatar = Transform.getOrNull(engine.PlayerEntity)
    if (!avatar) {
      if (isMobile()) this.aim.clear()
      this.audio.update(dt)
      if (this.speedApplied) this.updateLocomotion(false)
      return
    }
    this.elapsed += dt
    this.progress.uiTime = this.elapsed
    this.avatar = avatar.position
    this.camera = Transform.getOrNull(engine.CameraEntity)?.position ?? this.camera
    if (this.startup) this.setInputMode('modal')
    if (!this.warden) {
      this.audio.update(dt)
      return
    }
    if (this.startup && this.introCamera === undefined) {
      this.returnToSpawn()
      this.showIntroCamera()
      this.startupCameraRequestedAt = this.elapsed
    } else if (this.avatar.y < center.y - 3 || distanceXZ(this.avatar, center) > arenaRecoveryRadius) {
      // Recover before combat if the player falls or clips past the perimeter.
      if (this.elapsed >= this.nextSpawnRecoveryAt) {
        if (isMobile() && this.result?.won === false) this.resetResultView()
        this.returnToSpawn()
      }
      return
    }
    const dodge = inputSystem.isTriggered(InputAction.IA_SECONDARY, PointerEventType.PET_DOWN)
    if (this.progress.starting) {
      this.learnOpen = false
      this.lastPositionReport = undefined
      this.startupOpeningAt = undefined
      this.tutorialMoved = false
      this.tutorialFollowupAge = undefined
      this.audio.stopStoryVoice()
      this.audio.update(dt)
      this.vialChargeAt = undefined
      this.resetIntro()
      this.resetResultView()
      this.lastPlayer = this.avatar
      this.movingUntil = 0
      this.setInputMode('modal')
      this.fx.setPlayerFreeze(0, this.avatar)
      this.drawCoin()
      this.drawPowerUp()
      this.drawVial(dt)
      this.updateLocomotion(false)
      this.warden.showWeakPoint(undefined, this.elapsed, 0)
      return
    }
    const distance = distanceXZ(this.avatar, this.lastPlayer)
    if (!this.combat || this.playerRecoveryRemaining > 0 || distance > Math.max(0.9, dt * movementSampleMaxSpeed)) {
      this.movingUntil = 0
    } else if (dt > 0 && distance > dt * 0.4) {
      this.movingUntil = this.elapsed + movementPoseGrace
    }
    const previousTutorialStep = this.tutorialStep
    if (this.progress.ranked) {
      this.unlockPointer()
      this.progress.tickSolo(dt)
      this.updateSoloView(dt, dodge)
    } else {
      this.battle.update(dt, this.avatar, dodge)
      this.updateFeedback(dt, this.battle.hp, this.battle.hearts, this.battle.flash, this.battle.flashAt, this.battle.kick, this.battle.flashTint)
    }
    if (this.startup) {
      if (!this.startupReady) return
      if (!this.startupReadyLogged) {
        this.startupReadyLogged = true
        console.log('[BACKFIRE] Ready to continue in ' + ((Date.now() - this.startupBeganAt) / 1000).toFixed(2) + 's')
      }
      if (inputSystem.isTriggered(InputAction.IA_ANY, PointerEventType.PET_DOWN)) this.confirmStartup()
      if (this.startupOpeningProgress !== 1) return
      this.startupOpeningAt = undefined
      this.startup = undefined
    }
    const tutorialStep = this.tutorialStep
    if (this.phase === 'RESULT') {
      if (!this.showResult) this.learnOpen = false
      this.tutorialFollowupAge = undefined
    }
    else if (previousTutorialStep === 'ultimate' && !tutorialStep) this.tutorialFollowupAge = 0
    else if (this.combat && this.tutorialFollowupAge !== undefined) this.tutorialFollowupAge += dt
    if (tutorialStep === 'opening' && !this.tutorialMoved && distance > 0.015 &&
      (isMobile() ? this.movingUntil > this.elapsed : movementActions.some(action => inputSystem.isPressed(action)))) {
      this.tutorialMoved = true
    }
    this.updateIntro()
    this.updateStory()
    this.updateResultView(dt, avatar.rotation)
    const playerDefeated = this.phase === 'RESULT' && this.result?.won === false
    if (playerDefeated) {
      // disableAll also disables emotes. Keep the fall and down pose available on every client.
      this.setInputMode('frozen')
      if (PointerLock.getOrNull(engine.CameraEntity)?.isPointerLocked) {
        PointerLock.getMutable(engine.CameraEntity).isPointerLocked = false
      }
    }
    this.updatePlayerReaction(this.remote?.hearts ?? this.battle.hearts)
    this.updateAudio(dt)
    const freeze = this.playerFreezeRemaining
    if (!playerDefeated) this.setInputMode(this.modal ? 'modal' : this.playerRecoveryRemaining > 0 ? 'frozen' : 'free')
    // The ice belongs to this defeat, not to an emote attempt. Retrying a fall must never refreeze it.
    const defeatStart = this.resultView?.startedAt
    const defeatFreeze = playerDefeated && this.result?.defeatedBy === 'ice' && defeatStart !== undefined
      ? Math.max(0, defeatIceHoldSeconds - (this.elapsed - defeatStart))
      : 0
    this.fx.setPlayerFreeze(playerDefeated ? defeatFreeze : freeze, this.avatar,
      playerDefeated ? defeatIceHoldSeconds : undefined)
    const remoteAge = this.remote ? this.elapsed - this.frameAt : 0
    const boost = this.remote ? (this.remote.speedBoostRemaining ?? 0) - remoteAge : this.battle.speedBoostRemaining
    const weakPoint = this.combat ? (this.remote ? this.remote.weakPoint : this.battle.weakPoint) : undefined
    const remaining = weakPoint ? weakPoint.until - this.now - remoteAge : 0
    this.updateLocomotion(this.combat && boost > 0)
    this.drawCoin(this.combat ? (this.remote ? this.remote.coin : this.battle.coin) : undefined)
    this.drawPowerUp(this.combat ? (this.remote ? this.remote.powerUp : this.battle.powerUp) : undefined)
    this.drawVial(dt, this.combat ? (this.remote ? this.remote.vial : this.battle.vial) : undefined)
    const loadout = this.loadout
    if (this.selecting && this.flight && loadout) this.warden.prepareArmor(loadout)
    this.warden.showWeakPoint(weakPoint?.part, this.elapsed, remaining)
    this.drawMovementDust(dt)
    this.lastPlayer = this.avatar
  }

  private updateIntro() {
    if (this.phase !== 'INTRO') {
      if (this.introFramed) this.resetIntro()
      return
    }
    const warden = this.warden!
    if (!this.introFramed) {
      if (this.introCamera === undefined ||
        MainCamera.getOrNull(engine.CameraEntity)?.virtualCameraEntity !== this.introCamera) {
        this.returnToSpawn()
        this.showIntroCamera()
      }
      this.introFramed = true
      this.audio.startIntro()
    }
    if (!this.introTauntStarted && this.audio.introVoiceStarted) {
      warden.playIntroTaunt()
      this.introTauntStarted = true
    }
    if (this.introTransitionEnd === undefined) {
      if (this.audio.introVoiceFinished) this.beginIntroTransition()
      return
    }
    if (this.elapsed < this.introTransitionEnd || this.showWelcome) return
    this.continueIntro()
  }

  private continueIntro(bossMode?: BossMode) {
    if (this.remote && !this.progress.send({ type: 'continueIntro', bossMode })) return
    if (!this.remote) this.battle.continueIntro(bossMode)
    this.introTransitionEnd = Infinity
  }

  private updateCardDeal() {
    if (!this.selecting) {
      this.cardDeal = undefined
      return
    }
    if (this.cardDeal?.choiceAt !== this.choiceAt) {
      // Align the card reveal with the fight's simulation clock.
      this.cardDeal = { choiceAt: this.choiceAt, startedAt: this.elapsed - Math.max(0, this.now - this.choiceAt), nextCue: 0 }
    }
    if (this.flight || this.progress.menu || !this.cards.length) return
    const age = this.cardDealAge
    // Play one flutter for the shared spin and a snap when each individual spin ends.
    while (this.cardDeal.nextCue <= this.cards.length) {
      const cue = this.cardDeal.nextCue
      const landing = cue > 0
      const { start, spinSeconds } = cardDealTiming(Math.max(0, cue - 1))
      const playAt = landing ? start + spinSeconds : start
      if (age < playAt) break
      this.cardDeal.nextCue++
      if (age - playAt < 0.16) {
        const pitch = landing ? undefined : cardSpinCueSeconds / cardDealTiming(this.cards.length - 1).spinSeconds
        this.fx.sound(landing ? 'card-reveal' : 'card-spin', this.avatar, landing ? 0.70 : 1, true, undefined, pitch)
      }
    }
  }

  private updateAudio(dt: number) {
    this.updateCardDeal()
    const phase = distanceXZ(this.avatar, center) <= arenaMusicRadius ? this.phase : undefined
    // Keep the score bed active while the server acknowledges Play.
    const returningIntroFinished = this.showWelcome || (this.introTransitionEnd === Infinity && this.progress.tutorialComplete)
    this.audio.update(dt, phase, returningIntroFinished)
    if (!this.combat) {
      this.vialChargeAt = undefined
      this.powerUpNotice = undefined
    }
    else if (this.vialChargeAt !== undefined && this.elapsed >= this.vialChargeAt) {
      this.vialChargeAt = undefined
      if (this.ultimateReady) this.fx.sound('charge-ready', this.avatar, 0.65, true)
    }
    if (this.progress.upgradeAt > this.lastUpgradeSoundAt) {
      this.lastUpgradeSoundAt = this.progress.upgradeAt
      this.fx.sound('upgrade-done', this.avatar, 0.64, true)
    }
  }

  private updateStory() {
    const phase = this.phase
    if (phase !== this.storyPhase) {
      const finishingReforge = (this.storyPhase === 'REFORGE' && phase === 'SELECT_2')
        || (this.storyPhase === 'REFORGE_3' && phase === 'SELECT_3')
      const continuingRematch = this.audio.rematchVoicePlaying
        && (phase === 'READY' || phase === 'SELECT_1' || phase === 'FIGHT_1')
      this.storyPhase = phase
      if (!finishingReforge && !continuingRematch) this.audio.stopStoryVoice()
      this.reforgeVoiceAt = phase === 'REFORGE' || phase === 'REFORGE_3'
        ? this.elapsed + reforgeVoiceDelay : undefined
      this.updateFurnace()
    }
    if (this.reforgeVoiceAt !== undefined && this.elapsed >= this.reforgeVoiceAt) {
      this.reforgeVoiceAt = undefined
      this.audio.playStoryVoice(phase === 'REFORGE_3' ? 'reforgeThree' : 'reforgeTwo')
    }
  }

  private updateResultView(dt: number, avatarRotation: Quaternion) {
    const result = this.result
    if (this.phase !== 'RESULT' || !result) {
      this.resetResultView()
      return
    }

    const pose = result.won ? this.warden!.frame() : undefined
    const subject = pose?.position ?? this.avatar
    const view = this.resultView ??= this.startResultView(subject, pose?.rotation ?? avatarRotation, result.won)
    this.frameResultCamera(view, subject, result.won, dt)
    if (view.shownAt !== undefined) {
      const star = view.nextStar
      if (star < result.rewards.stars && this.resultAge >= resultStarImpactAt(star)) {
        // D, E, F-sharp continue the victory cue's rising melody.
        this.fx.sound('ui-result-star', this.avatar, 0.36, true, undefined, 2 ** (star / 6))
        view.nextStar++
      }
      return
    }

    if (view.voiceEndsAt === undefined && this.elapsed - view.startedAt >= resultFocusSeconds) {
      view.voiceEndsAt = this.elapsed + this.audio.playStoryVoice(result.won ? 'victory' : 'defeat')
    }
    const battleFinished = this.remote?.showResult ?? this.battle.showResult
    const fallFinished = view.defeatSettled || this.elapsed - view.startedAt >= maxDefeatPoseWaitSeconds
    if (!battleFinished || (!result.won && !fallFinished) || this.playerRecoveryRemaining > 0 ||
      this.fx.heartLossAnimating || view.voiceEndsAt === undefined || this.elapsed < view.voiceEndsAt) return

    view.shownAt = this.elapsed
    this.playUiSound(result.won ? 'victoryReveal' : 'defeatReveal')
  }

  private startResultView(subject: Point, rotation: Quaternion, won: boolean): ResultView {
    const distance = won ? bossResultCameraDistance + bossResultCameraPullback : playerResultCameraDistance
    const facing = Vector3.rotate(Vector3.Forward(), rotation)
    const forward = Vector3.normalize(point(facing.x, 0, facing.z))
    const right = point(forward.z, 0, -forward.x)
    const directions = [0.52, -0.52].map(offset => Vector3.normalize(Vector3.add(forward, Vector3.scale(right, offset))))
    const inward = Vector3.normalize(point(center.x - subject.x, 0, center.z - subject.z))
    const insideArena = (dir: Point) =>
      distanceXZ(Vector3.add(subject, Vector3.scale(dir, distance)), center) <= resultCameraArenaRadius
    let direction = directions.find(insideArena) ?? inward
    // Prefer an arc toward the subject's front. Near the rails, swing inward instead.
    const clockwise = turnResultView(direction, resultOrbitAngle)
    const counterclockwise = turnResultView(direction, -resultOrbitAngle)
    let orbit = Vector3.dot(clockwise, forward) >= Vector3.dot(counterclockwise, forward) ? resultOrbitAngle : -resultOrbitAngle
    if (!insideArena(turnResultView(direction, orbit))) orbit = -orbit
    if (!insideArena(turnResultView(direction, orbit))) direction = inward
    const view: ResultView = {
      startedAt: this.elapsed, direction, orbitSign: Math.sign(orbit), focus: subject,
      previousCamera: MainCamera.getOrNull(engine.CameraEntity)?.virtualCameraEntity as Entity | undefined, nextStar: 0
    }
    const camera = this.resultCamera ??= engine.addEntity()
    this.frameResultCamera(view, subject, won, 0)
    VirtualCamera.createOrReplace(camera, {
      fov: won ? 57 : 54,
      defaultTransition: { transitionMode: VirtualCamera.Transition.Time(resultFocusSeconds) }
    })
    MainCamera.createOrReplace(engine.CameraEntity, { virtualCameraEntity: camera })
    return view
  }

  private frameResultCamera(view: ResultView, subject: Point, won: boolean, dt: number) {
    const chest = won ? this.warden!.chest : undefined
    const age = this.elapsed - view.startedAt
    const drift = clamp01(age / resultShotSeconds)
    const movingAge = Math.max(0, age - resultFocusSeconds)
    const rampAge = Math.min(movingAge, resultOrbitRampSeconds)
    const orbitAge = movingAge - rampAge + rampAge ** 2 / (2 * resultOrbitRampSeconds)
    const angle = 2 * Math.PI * (orbitAge % resultOrbitSeconds) / resultOrbitSeconds
    const direction = turnResultView(view.direction, view.orbitSign * angle)
    const fallAge = this.elapsed - (view.defeatStartedAt ?? this.elapsed)
    const timing = playerDefeatReactions[this.result?.defeatedBy ?? 'rocket']
    const fall = clamp01((fallAge - timing.drop) / (timing.impact - timing.drop))
    const groundDrop = (defeatDepths[view.defeatGroundLevel ?? 0] - defeatDepths[0]) * fall
    const target = chest ? point(subject.x + (chest.x - subject.x) * 0.44,
      subject.y + Math.max(1.45, (chest.y - subject.y) * 0.60) + 1.35 * (1 - drift),
      subject.z + (chest.z - subject.z) * 0.44)
      : point(subject.x, subject.y + 0.90 - 0.52 * fall - groundDrop, subject.z)
    // Follow the subject through the fall with enough damping to keep the impact in frame.
    view.focus = Vector3.lerp(view.focus, target, dt === 0 ? 1 : 1 - Math.exp(-dt * 15))
    const distance = won ? bossResultCameraDistance + bossResultCameraPullback * drift : playerResultCameraDistance - 0.28 * drift
    const x = view.focus.x + direction.x * distance
    const z = view.focus.z + direction.z * distance
    // Rise gradually where a complete orbit takes the camera through the perimeter.
    const rail = clamp01((Math.hypot(x - center.x, z - center.z) - (resultCameraArenaRadius - 4)) / 8)
    const lift = (won ? 2.3 : 3.7) * rail * rail * (3 - 2 * rail)
    const position = point(x, subject.y + (won ? 8.2 : 2.18 - 0.44 * fall - groundDrop) + lift, z)
    // Track the collapsing torso while the camera orbits the whole boss.
    let focus = view.focus
    if (chest) {
      const easeOut = clamp01((drift - 0.68) / 0.32)
      const tracking = 1 - easeOut * easeOut * (3 - 2 * easeOut)
      focus = point(focus.x + (chest.x - focus.x) * 0.60 * tracking,
        focus.y + (chest.y - focus.y) * 0.20 * tracking,
        focus.z + (chest.z - focus.z) * 0.60 * tracking)
    }
    // Leave room for the result panel as the shot settles.
    const offset = clamp01((drift - 0.45) / 0.55)
    const right = Vector3.normalize(point(focus.z - position.z, 0, position.x - focus.x))
    const chestOffset = chest ? Vector3.dot(Vector3.subtract(chest, focus), right) : 0
    const canvas = !won && isMobile() ? UiCanvasInformation.getOrNull(engine.RootEntity) : undefined
    const mobileDefeatLead = canvas && canvas.width > canvas.height ? 1.13 : 0.66
    const lead = (won ? Math.max(3.2, chestOffset + 1.8) : mobileDefeatLead) * offset * offset * (3 - 2 * offset)
    const lookAt = Vector3.add(focus, Vector3.scale(right, lead))
    let rotation = Quaternion.fromLookAt(position, lookAt)
    const impactAt = won ? this.bossCollapseAt : view.defeatImpactAt ?? -Infinity
    const shakeAge = this.elapsed - impactAt
    const shakeSeconds = won ? bossCollapseShakeSeconds : defeatLandingShakeSeconds
    if (shakeAge < shakeSeconds) {
      const gain = won ? 1 : this.result?.defeatedBy === 'rocket' ? 0.72 : 0.46
      const strength = gain * (1 - shakeAge / shakeSeconds) ** 2
      const wave = 2 * Math.PI * 5 * shakeAge
      const shake = Quaternion.fromEulerDegrees(
        2 * strength * Math.cos(wave),
        0.9 * strength * Math.sin(wave * 1.2),
        0.5 * strength * Math.sin(wave)
      )
      rotation = Quaternion.multiply(rotation, shake)
    }
    const camera = this.resultCamera!
    if (Transform.has(camera)) {
      const transform = Transform.getMutable(camera)
      transform.position = position
      transform.rotation = rotation
    } else Transform.create(camera, { position, rotation })
  }

  private resetResultView() {
    this.bossCollapseAt = -Infinity
    const view = this.resultView
    if (!view) return
    const camera = MainCamera.getMutableOrNull(engine.CameraEntity)
    if (camera && camera.virtualCameraEntity === this.resultCamera) {
      const previous = view.previousCamera
      camera.virtualCameraEntity = previous !== undefined && VirtualCamera.has(previous) ? previous : undefined
    }
    this.resultView = undefined
    this.resetPlayerDefeat()
  }

  private updateFurnace() {
    const extinguished = this.phase === 'RESULT' && this.result?.won === true
    if (this.furnaceExtinguished === extinguished) return
    const gate = engine.getEntityOrNullByName('Boss Gate')
    if (gate === null) return
    const emitters = this.furnaceEmitters ?? Array.from(engine.getEntitiesWith(ParticleSystem))
      .filter(([entity, particle]) => Transform.getOrNull(entity)?.parent === gate &&
        particle.texture?.src.toLowerCase() === furnaceTexture)
      .map(([entity, particle]) => ({ entity, active: particle.active }))
    if (emitters.length === 0) return
    this.furnaceEmitters = emitters
    this.furnaceExtinguished = extinguished
    for (const { entity, active } of emitters) {
      ParticleSystem.getMutable(entity).active = extinguished ? false : active
    }
  }

  private updateSoloView(dt: number, dodge: boolean) {
    const frame = this.progress.frame
    if (!frame) { this.modal = true; return }
    const first = frame !== this.remote
    this.remote = frame
    const warden = this.warden!
    this.modal = frame.modal
    if (first) this.frameAt = this.elapsed
    // The intro pose follows local voice timing while the ranked Warden stands still.
    if (frame.phase === 'INTRO' && this.introFramed) warden.advance(dt)
    else warden.sync(frame.pose, dt)
    if (first) {
      if (!frame.flight) this.projectedFlight = undefined
      else if (this.projectedFlight?.when !== frame.flight.when) {
        const sides = [this.screen(warden.socket('L')), this.screen(warden.socket('R'))]
        const { when, pick } = frame.flight
        this.projectedFlight = {
          when, pick, startedAt: this.elapsed - Math.max(0, frame.now - when),
          slots: frame.cards.map((_, i) => i === pick ? { x: 0.5, y: 0.91 } : sides.shift()!)
        }
      }
      this.drawFields(frame)
      for (const effect of this.progress.effects.splice(0)) this.playEffect(effect)
    }
    if (this.combat && this.elapsed >= this.nextPositionSampleAt) {
      this.nextPositionSampleAt = this.elapsed + 0.05
      const previous = this.lastPositionReport
      if (!previous || Vector3.distanceSquared(previous.at, this.avatar) >= 0.0001 || this.elapsed - previous.when >= 0.35) {
        this.progress.send({ type: 'position', at: this.avatar })
        const { x, y, z } = this.avatar
        this.lastPositionReport = { at: point(x, y, z), when: this.elapsed }
      }
    } else if (!this.combat) this.lastPositionReport = undefined
    if (this.combat && this.loadout && this.playerRecoveryRemaining === 0) {
      const weapon = this.loadout.player
      const remaining = this.fireCooldown
      const weakPoint = frame.weakPoint && frame.weakPoint.until > frame.now + this.elapsed - this.frameAt ? frame.weakPoint.part : undefined
      const target = this.aim.update(this.elapsed, warden, this.avatar, this.stats(weapon).range, remaining === 0,
        this.tutorialStep !== undefined || aimGuideVisible(this.cooldown, remaining), weakPoint)
      const hover = target ?? this.aim.hover
      if (hover && (hover.status === 'ready' || hover.status === 'cooldown')) {
        if (target || this.elapsed >= this.nextAimSampleAt) {
          this.nextAimSampleAt = this.elapsed + 0.1
          this.sentTarget = true
          this.progress.send({ type: 'target', camera: hover.camera, at: hover.at, fire: Boolean(target) })
        }
      } else if (this.sentTarget) {
        this.progress.send({ type: 'targetClear' })
        this.sentTarget = false
      }
      if (dodge && frame.dodgeReady) {
        this.progress.send({ type: 'dodge' })
        this.dodge()
      }
    } else this.aim.clear()
    this.updateFeedback(dt, frame.hp, frame.hearts, frame.flash, frame.flashAt, frame.recoil, frame.flashTint)
  }

  private drawCoin(coin?: CoinPickup) {
    if (!coin) {
      this.coinVisual.hide()
      this.coinPosition = undefined
      return
    }
    const at = this.coinVisual.show(coin.at, this.camera, this.elapsed, coin.id * 1.34)
    this.coinPosition = { id: coin.id, at }
  }

  private drawPowerUp(pickup?: PowerUpPickup) {
    const kind = pickup?.kind
    if (this.shownPowerUp && this.shownPowerUp !== kind) {
      this.powerUpVisuals[this.shownPowerUp].hide()
    }
    if (pickup) this.powerUpVisuals[pickup.kind].show(pickup.at, this.camera, this.elapsed)
    this.shownPowerUp = kind
  }

  private drawVial(dt: number, vial?: VialPickup) {
    const tutorialTarget = this.tutorialStep === 'vial' ? vial?.at : undefined
    this.tutorialTrail.update(dt, this.avatar, this.camera, tutorialTarget)
    if (!vial) {
      this.vialVisual.hide()
      this.vialPosition = undefined
      return
    }
    this.vialVisual.setKind(vial.weapon)
    const center = this.vialVisual.show(vial.at, this.camera, this.elapsed)
    this.vialPosition = { pickup: vial, center }
  }

  private drawMovementDust(dt: number) {
    const dashing = this.elapsed < this.dashDustUntil
    if (!this.combat || (!this.speedApplied && !dashing)) return
    if (this.inputMode !== 'free' || this.avatar.y > center.y + 0.5 || this.lastPlayer.y > center.y + 0.5) {
      this.distanceToNextDust = 0
      return
    }
    const dx = this.avatar.x - this.lastPlayer.x, dz = this.avatar.z - this.lastPlayer.z
    const distance = Math.hypot(dx, dz)
    // Ignore teleports and vertical motion at takeoff and landing.
    const movementLimit = Math.min(3.6, dashing ? Math.max(1.8, dt * 30) : Math.max(0.9, dt * movementSampleMaxSpeed))
    if (dt <= 0 || distance > movementLimit || Math.abs(this.avatar.y - this.lastPlayer.y) > 0.10) {
      this.distanceToNextDust = 0
      return
    }
    if (distance < Math.max(0.002, dt * dustMinSpeed)) {
      if (this.elapsed - this.lastDustMotion > 0.16) this.distanceToNextDust = 0
      return
    }
    this.lastDustMotion = this.elapsed

    // Sample between observed positions so fast movement can't open gaps in the trail.
    const forward = point(dx / distance, 0, dz / distance)
    let offset = this.distanceToNextDust
    for (; offset <= distance; offset += dustSpacing) {
      const at = Vector3.lerp(this.lastPlayer, this.avatar, offset / distance)
      this.dustSide *= -1
      const side = this.dustSide * 0.12
      at.x += forward.z * side - forward.x * 0.12
      at.z -= forward.x * side + forward.z * 0.12
      at.y += 0.17
      this.fx.footstepDust(at, forward, this.dustSide, !dashing)
    }
    this.distanceToNextDust = offset - distance
  }

  private updateLocomotion(boosted: boolean) {
    if (this.speedApplied === boosted) return

    const current = AvatarLocomotionSettings.getOrNull(engine.PlayerEntity)
    if (this.speedApplied === undefined) this.normalWalkSpeed = current?.walkSpeed
    if (this.speedApplied && !boosted) this.fx.clearBoostDust()
    this.speedApplied = boosted
    this.distanceToNextDust = 0
    const scale = boosted ? speedBoostScale : 1
    AvatarLocomotionSettings.createOrReplace(engine.PlayerEntity, {
      ...current,
      walkSpeed: boosted ? (this.normalWalkSpeed ?? 1.5) * scale : this.normalWalkSpeed,
      jogSpeed: playerJogSpeed * scale,
      runSpeed: playerRunSpeed * scale
    })
  }

  private animateCoinPickup(coin: CoinPickup) {
    const at = this.coinPosition?.id === coin.id ? this.coinPosition.at : coin.at
    this.coinFlight = { ...this.screen(at, true), when: this.elapsed }
  }

  private animateVialPickup(vial: VialPickup) {
    const previous = this.vialPosition
    const { at, weapon } = vial
    const origin = previous?.pickup.weapon === weapon && previous.pickup.at.x === at.x && previous.pickup.at.z === at.z
      ? previous.center : point(at.x, at.y + 0.9, at.z)
    this.vialFlight = { ...this.screen(origin, true), when: this.elapsed, weapon }
    this.vialChargeAt = this.elapsed + pickupFlightSeconds
  }

  private drawFields(frame: Snapshot) {
    const ids = new Set(frame.ground.map(field => field.id))
    for (const [id, sprite] of this.fields) if (!ids.has(id)) {
      this.fx.recycleWarning(sprite)
      this.fields.delete(id)
    }
    for (const field of frame.ground) {
      let sprite = this.fields.get(field.id)
      if (!sprite || sprite.kind !== field.shape.kind) {
        if (sprite) this.fx.recycleWarning(sprite)
        sprite = this.fx.acquireWarning(field.shape)
        this.fields.set(field.id, sprite)
      }
      this.fx.ground(sprite, field.shape, field.tint, field.alpha)
    }
  }

  private playEffect(effect: Effect) {
    switch (effect[0]) {
      case 'sound': {
        const cue = effect[1]
        // Older ranked servers still send attack warnings. Reforge has its own unscoped cue.
        const attackWarning = cue === 'warn-ultimate' || (cue === 'warn' && (effect[4] === true || effect[5] != null))
        if (!attackWarning && cue !== 'card-flick' && cue !== 'card-land' && cue !== 'result-star') {
          this.fx.sound(...effect.slice(1) as Parameters<FX['sound']>)
        }
        break
      }
      case 'particle': this.fx.particle(...effect.slice(1) as Parameters<FX['particle']>); break
      case 'sparks': this.fx.sparks(...effect.slice(1) as Parameters<FX['sparks']>); break
      case 'beam': this.fx.beam(effect[1], effect[2], effect[3], effect[4], effect[5], this.camera, effect[7]); break
      case 'voltStrike': this.fx.voltStrike(effect[1], effect[2], effect[3], effect[4]); break
      case 'flameJet': {
        const cast = effect[5] ?? undefined
        const length = effect[6] ?? (cast === undefined ? this.stats('flame').range : undefined)
        this.fx.flameJet(effect[1], effect[2], effect[3], effect[4], cast, length)
        break
      }
      case 'igniteWarden': this.fx.igniteWarden(effect[1]); break
      case 'cryoLaunch': this.fx.cryoLaunch(effect[1], effect[2], effect[3], effect[4]); break
      case 'cryoImpact': this.fx.cryoImpact(effect[1], effect[2], effect[3], effect[4], effect[5], effect[6]); break
      case 'missileLaunch': this.fx.missileLaunch(effect[1], effect[2], effect[3] ?? undefined); break
      case 'missileImpact': this.fx.missileImpact(effect[1], effect[2], effect[3], effect[4] ?? undefined, effect[5], effect[6], effect[7], effect[8]); break
      case 'clear': this.fx.clear(); this.aim.clear(); break
      case 'stopCast': this.fx.stopCast(effect[1]); break
      case 'equip': equipPlayerWeapon(effect[1]); break
      case 'playerAttack': this.playPlayerAttack(effect[1]); break
      case 'playerKnockback': Physics.applyImpulseToPlayer(effect[1]); break
      case 'playerHit': this.fx.playerHit(effect[1]); break
      case 'holster': clearPlayerWeapon(); break
      case 'respawn': this.returnToSpawn(); break
      case 'coin': this.animateCoinPickup(effect[1]); break
      case 'vialPickup': this.animateVialPickup(effect[1]); break
    }
  }

  private unlockPointer() {
    if (this.pointerReady) return
    PointerLock.createOrReplace(engine.CameraEntity, { isPointerLocked: false })
    this.pointerReady = true
  }

  private setInputMode(mode: 'free' | 'modal' | 'frozen') {
    if (this.inputMode === mode) return
    this.inputMode = mode
    if (mode === 'free') {
      InputModifier.deleteFrom(engine.PlayerEntity)
      return
    }
    if (mode === 'modal' && PointerLock.getOrNull(engine.CameraEntity)?.isPointerLocked) {
      PointerLock.getMutable(engine.CameraEntity).isPointerLocked = false
    }
    const flags = mode === 'modal' ? { disableAll: true } : {
      disableWalk: true, disableJog: true, disableRun: true, disableJump: true, disableDoubleJump: true, disableGliding: true
    }
    InputModifier.createOrReplace(engine.PlayerEntity, { mode: InputModifier.Mode.Standard(flags) })
  }

  private resetPlayerDefeat() {
    if (!this.defeated) return
    this.defeated = false
    this.knockdownEndsAt = 0
    clearPlayerDefeat()
  }

  private returnToSpawn() {
    this.resetPlayerDefeat()
    this.nextSpawnRecoveryAt = this.elapsed + 1
    void movePlayerTo({ newRelativePosition: spawn, cameraTarget: point(center.x, center.y + 6, center.z) })
  }

  private dodge() {
    const avatar = Transform.get(engine.PlayerEntity)
    const camera = Transform.getOrNull(engine.CameraEntity)
    const key = (a: InputAction) => Number(inputSystem.isPressed(a))
    const forward = key(InputAction.IA_FORWARD) - key(InputAction.IA_BACKWARD)
    const right = key(InputAction.IA_RIGHT) - key(InputAction.IA_LEFT)
    const cameraForward = Vector3.rotate(Vector3.Forward(), camera?.rotation ?? avatar.rotation)
    const flatForward = Vector3.normalize(point(cameraForward.x, 0, cameraForward.z))
    const side = point(flatForward.z, 0, -flatForward.x)
    const measured = Vector3.subtract(this.avatar, this.lastPlayer)
    const direction = forward || right ? Vector3.add(Vector3.scale(flatForward, forward), Vector3.scale(side, right))
      : Math.hypot(measured.x, measured.z) > 0.012 ? measured : Vector3.rotate(Vector3.Forward(), avatar.rotation)
    const flat = Vector3.normalize(point(direction.x, 0, direction.z))
    this.dashDustUntil = this.elapsed + playerDash.creditWindow
    if (this.avatar.y <= center.y + 0.5) {
      const takeoff = point(this.avatar.x - flat.x * 0.23, this.avatar.y + 0.17, this.avatar.z - flat.z * 0.23)
      this.fx.footstepDust(takeoff, flat, this.dustSide, false)
      this.distanceToNextDust = dustSpacing
    }
    Physics.applyImpulseToPlayer(flat, playerDash.impulse)
  }

  private screen(p: Point, pickup = false) {
    const camera = Transform.getOrNull(engine.CameraEntity)
    const ui = UiCanvasInformation.getOrNull(engine.RootEntity)
    const aspect = ui?.width && ui.height ? ui.width / ui.height : 16 / 9
    if (!camera) return { x: 0.5, y: 0.31 }
    const q = camera.rotation
    const view = Vector3.rotate(Vector3.subtract(p, camera.position), Quaternion.create(-q.x, -q.y, -q.z, q.w))
    const lens = Math.tan(27 / 180 * Math.PI)
    if (view.z < 0.2) return { x: view.x < 0 ? 0.12 : 0.88, y: 0.31 }
    return {
      x: Math.min(pickup ? 0.98 : 0.91, Math.max(pickup ? 0.02 : 0.09, 0.5 + 0.5 * view.x / (view.z * lens * aspect))),
      y: Math.min(pickup ? 0.98 : 0.82, Math.max(pickup ? 0.02 : 0.17, 0.5 - 0.5 * view.y / (view.z * lens)))
    }
  }

  private readonly streamMuzzle = (target: Point) => this.playerMuzzle(target)

  private updatePlayerReaction(hearts: number) {
    const lostHeart = this.previousPlayerHearts !== undefined && hearts < this.previousPlayerHearts
    this.previousPlayerHearts = hearts
    const result = this.result
    if (this.phase === 'RESULT' && result?.won === false) {
      const view = this.resultView
      const weapon = result.defeatedBy
      // Older ranked snapshots can still have a freeze timer with no weapon attribution.
      if (!view || this.elapsed - view.startedAt < resultFocusSeconds ||
        (weapon === undefined && this.playerFreezeRemaining > 0)) return
      this.updateDefeatReaction(view, weapon ?? 'rocket')
      return
    }
    if (lostHeart && this.playerFreezeRemaining === 0) {
      this.knockdownEndsAt = this.elapsed + playerKnockdownSeconds
      this.firingPose = undefined
      this.recoilEndsAt = undefined
      playPlayerKnockdown()
    } else if (this.knockdownEndsAt > 0 && this.elapsed >= this.knockdownEndsAt) {
      this.knockdownEndsAt = 0
    }
  }

  private updateDefeatReaction(view: ResultView, weapon: Weapon) {
    const mobile = isMobile()
    if (Vector3.distanceSquared(this.avatar, this.lastPlayer) >= defeatMotionThresholdSquared) {
      view.defeatMotionAt = this.elapsed
    }
    const down = playerIsDown()
    const reaction = playerDefeatReactions[weapon]
    const facing = Vector3.rotate(Vector3.Forward(), Transform.get(engine.PlayerEntity).rotation)
    const contact = Vector3.add(this.avatar, Vector3.scale(facing, reaction.contact))
    if (!view.defeatPlayback) {
      if ((mobile && this.elapsed - view.startedAt < mobileDefeatEmoteSpacing) ||
        this.elapsed - (view.defeatMotionAt ?? view.startedAt) < defeatStillSeconds) return
      this.defeated = true
      this.knockdownEndsAt = 0
      this.firingPose = undefined
      this.recoilEndsAt = undefined
      this.requestDefeatPose(view, weapon, defeatGroundLevel(this.avatar), false)
      return
    }

    const playback = view.defeatPlayback
    const state = playback.clip.state
    if (state === 'loading') return
    const level = view.defeatGroundLevel ?? defeatGroundLevel(this.avatar)
    if (state === 'failed' || state === 'interrupted' || (state === 'finished' && playback.clip.loop)) {
      this.retryDefeatPose(view, weapon, level, down)
      return
    }
    playback.acceptedAt ??= this.elapsed
    if (state === 'queued') {
      // A successful request can be queued or cancelled before the avatar moves.
      if (!playback.clip.loop && down !== true) {
        if (this.elapsed - playback.acceptedAt >= defeatStartTimeout) this.retryDefeatPose(view, weapon, level, down)
        return
      }
      // Give the engine time to switch from the fall to the looping pose.
      if (this.elapsed - playback.acceptedAt < defeatPlaybackGraceSeconds) return
    }
    if (playback.clip.loop) {
      if (down === false || (state === 'queued' && down !== true)) {
        view.defeatSettled = false
        const timeout = state === 'queued' ? defeatStartTimeout : defeatPlaybackGraceSeconds
        if (this.elapsed - playback.acceptedAt >= timeout) {
          this.retryDefeatPose(view, weapon, level, down)
        }
        return
      }
      if (view.defeatStartedAt !== undefined && this.elapsed < view.defeatStartedAt + playerDefeatSeconds) return
      this.knockdownEndsAt = 0
      view.defeatSettled = true
      if (down === true) playback.attempts = 1
      return
    }
    const firstStart = view.defeatStartedAt === undefined
    if (firstStart || (state === 'playing' && !playback.startConfirmed)) {
      playback.startConfirmed = state !== 'queued'
      view.defeatStartedAt = state === 'queued' ? this.elapsed - reaction.impact :
        state === 'finished' ? this.elapsed - playerDefeatSeconds : this.elapsed
      this.knockdownEndsAt = view.defeatStartedAt + playerDefeatSeconds
      if (firstStart && (weapon === 'tesla' || weapon === 'flame')) {
        this.fx.playerHit(weapon, weapon === 'tesla' ? reaction.impact + 0.18 : playerDefeatSeconds + 0.20)
        this.fx.sound(weapon === 'tesla' ? 'volt-tail' : 'burn-tail-short', this.avatar, 0.49, true)
      }
    }
    if (view.defeatStartedAt !== undefined && view.defeatImpactAt === undefined &&
      (state === 'finished' || (down !== false &&
        this.elapsed - view.defeatStartedAt >= reaction.impact))) {
      view.defeatImpactAt = this.elapsed
      const depth = defeatDepths[view.defeatGroundLevel ?? 0]
      this.fx.playerLanding(point(contact.x, this.avatar.y - depth + 0.035, contact.z), facing, weapon === 'rocket')
    }
    // Start the matching hold once all four falls are still, while Explorer is still playing the fall.
    const handoffAt = this.knockdownEndsAt - (playback.startConfirmed ? defeatHoldLeadSeconds : 0)
    if (state === 'finished' || (this.elapsed >= handoffAt && down !== false)) {
      this.requestDefeatPose(view, weapon, level, true)
    } else if (down === false && this.elapsed >= this.knockdownEndsAt) {
      this.retryDefeatPose(view, weapon, level, down)
    }
  }

  private retryDefeatPose(view: ResultView, weapon: Weapon, level: number, down: boolean | undefined) {
    const playback = view.defeatPlayback!
    const spacing = isMobile() ? mobileDefeatEmoteSpacing : defeatRetrySeconds
    const retryDelay = playback.clip.loop ? Math.min(2.4, spacing * playback.attempts) : spacing
    if (this.elapsed - playback.requestedAt < retryDelay ||
      this.elapsed - (view.defeatMotionAt ?? view.startedAt) < defeatStillSeconds) return
    // Retry the fall, then recover directly into the matching ground pose if playback is still failing.
    const hold = playback.clip.loop || down === true || view.defeatImpactAt !== undefined || playback.attempts >= 2
    if (!hold) {
      view.defeatStartedAt = undefined
      this.knockdownEndsAt = 0
    }
    this.requestDefeatPose(view, weapon, level, hold, hold === playback.clip.loop ? playback.attempts + 1 : 1)
  }

  private requestDefeatPose(view: ResultView, weapon: Weapon, level: number, hold: boolean, attempts = 1) {
    view.defeatSettled = false
    view.defeatGroundLevel = level
    view.defeatPlayback = { clip: playPlayerDefeat(weapon, level, hold), requestedAt: this.elapsed, attempts }
  }

  private playPlayerAttack(target: Point) {
    this.firingPose = { target, until: this.elapsed + firingPoseSeconds }
    this.recoilEndsAt = this.elapsed + playPlayerWeaponRecoil()
  }

  private playerMuzzle(target: Point) {
    const weapon = this.loadout?.player
    const muzzle = weapon && getAimedPlayerMuzzle(weapon, target, this.remote?.recoil ?? this.battle.kick)
    if (muzzle) return muzzle
    const avatar = Transform.get(engine.PlayerEntity)
    const right = Vector3.rotate(Vector3.Right(), avatar.rotation)
    const base = Vector3.add(point(this.avatar.x, this.avatar.y + 1.04, this.avatar.z), Vector3.scale(right, 0.28))
    return Vector3.add(base, Vector3.scale(Vector3.normalize(Vector3.subtract(target, base)), 0.49))
  }

  private updateFeedback(dt: number, hp: number, hearts: number, pulse: number, flashAt: number, recoil: number, tint?: HitPulseTint) {
    const warden = this.warden!
    const strength = warden.hitPulse(pulse, tint)
    const loadout = this.combat ? this.loadout : undefined
    if (this.recoilEndsAt !== undefined && (this.elapsed >= this.recoilEndsAt || !loadout)) {
      this.recoilEndsAt = undefined
    }
    if (loadout && this.recoilEndsAt === undefined && this.knockdownEndsAt === 0) readyPlayerWeapon(this.playerMoving)
    const firing = this.firingPose
    const playerWeapon = loadout?.player
    const streaming = playerWeapon === 'tesla' || playerWeapon === 'flame'
    const aimWeight = firing
      ? streaming && this.now - flashAt < 0.23
        ? 1
        : Math.min(1, Math.max(0, 1 - (this.elapsed - firing.until) / aimReleaseSeconds))
      : 0
    let target = playerWeapon && firing && aimWeight > 0 ? firing.target : undefined
    const hover = this.aim.hover
    if (target && streaming && hover && hover.status !== 'blocked' && hover.status !== 'far') target = hover.at
    setWeaponRecoil(recoil, playerWeapon, target, aimWeight)
    if (!target) this.firingPose = undefined
    const voltArm = loadout?.L === 'tesla' ? 'L' : loadout?.R === 'tesla' ? 'R' : undefined
    const result = this.phase === 'RESULT' ? this.result : undefined
    // Older ranked servers still expose the locked final-round loadout.
    const finishingWeapon = result?.won ? result.finishingWeapon ?? this.loadout?.player : undefined
    this.fx.updateWreckage(dt, finishingWeapon, warden, this.camera)
    this.fx.update(dt, this.camera, warden, this.streamMuzzle, tint === 'volt' ? strength : 0, voltArm)
    const glowAge = this.now - flashAt
    const barrel = loadout && glowAge < 0.135 ? getWeaponMuzzle(loadout.player) : undefined
    if (barrel && loadout) {
      Transform.getMutable(this.muzzleFlash.entity).parent = barrel.parent
      const fade = 1 - glowAge / 0.135
      this.fx.put(this.muzzleFlash, 'glow', weapons[loadout.player].tint, fade, barrel.position, 0.61, 0.61, undefined, true)
    } else this.fx.hide(this.muzzleFlash)
    const viewRotation = Transform.getOrNull(engine.CameraEntity)?.rotation
    const boss = warden.basePosition
    const bossAnchor = point(boss.x, boss.y + bossHeartHeight, boss.z)
    const showHearts = !this.learnOpen && this.phase !== 'INTRO' && this.phase !== 'RESULT'
    const bossMaxHp = this.remote ? bossHpByMode[this.remote.bossMode ?? 'normal'] : this.battle.maxHp
    const bossHalves = wardenHeartHalves(hp, bossMaxHp)
    const hitWithoutFillLoss = this.previousBossHp !== undefined && hp < this.previousBossHp
      && bossHalves === wardenHeartHalves(this.previousBossHp, bossMaxHp)
    this.previousBossHp = hp
    this.fx.heartBar('boss', bossHalves, bossAnchor, this.camera, 0.864, this.elapsed,
      { visible: showHearts, viewRotation, hitWithoutFillLoss })

    const playerAnchor = point(this.avatar.x, this.avatar.y + 2.7, this.avatar.z)
    this.fx.heartBar('player', hearts * 2, playerAnchor, this.camera, 0.56, this.elapsed, { visible: showHearts, viewRotation })
  }
}

