import { mobileModel } from './mobileModels'
import { AvatarMask } from '@dcl/ecs'
import {
  AvatarAnchorPointType, AvatarAttach, AvatarEmoteCommand, ColliderLayer, EmoteState, engine, Entity,
  GltfContainer, Name, Transform, VisibilityComponent
} from '@dcl/sdk/ecs'
import { Quaternion, Vector3 } from '@dcl/sdk/math'
import { isMobile } from '@dcl/sdk/platform'
import { stopEmote, triggerSceneEmote } from '~system/RestrictedActions'
import { getSceneInformation } from '~system/Runtime'
import { defeatDepths } from './backfire/defeatGround'

const weaponModels = {
  rocket: 'assets/Models/PlayerWeapons/BACKFIRE - Rocket Launcher.glb',
  tesla: 'assets/Models/PlayerWeapons/BACKFIRE - Tesla Blaster.glb',
  ice: 'assets/Models/PlayerWeapons/BACKFIRE - Ice Blaster.glb',
  flame: 'assets/Models/PlayerWeapons/BACKFIRE - Flamethrower.glb'
} as const

export type PlayerWeapon = keyof typeof weaponModels
const weaponPoses = ['ready', 'move', 'move-fire'] as const
// The fall assets keep a stationary tail past this point so the looping pose can load before they end.
export const playerDefeatSeconds = 4
// Drop and impact frames match the retimed 30 fps avatar clips.
export const playerDefeatReactions = {
  rocket: { drop: 45 / 30, impact: 68 / 30, contact: -0.32 },
  tesla: { drop: 52 / 30, impact: 80 / 30, contact: -0.28 },
  flame: { drop: 48 / 30, impact: 77 / 30, contact: -0.24 },
  ice: { drop: 41 / 30, impact: 72 / 30, contact: 0.32 }
} as const satisfies Record<PlayerWeapon, { drop: number; impact: number; contact: number }>
type WeaponPose = typeof weaponPoses[number]

const weaponEmote = (weapon: PlayerWeapon, pose: WeaponPose) => `assets/animations/player-weapons/${weapon}-${pose}_emote.glb`
const knockdownEmote = 'assets/animations/player-knockdown_emote.glb'
const defeatEmote = (weapon: PlayerWeapon, level: number, hold: boolean) =>
  `assets/animations/player-defeats/${weapon}-${level}-${hold ? 'down' : 'fall'}_emote.glb`
const playerWeapons = Object.keys(weaponModels) as PlayerWeapon[]

export function playerWeaponAssets() {
  const armedPoses = (weapon: PlayerWeapon) => weaponPoses.map(pose => weaponEmote(weapon, pose))
  const defeatPoses = (weapon: PlayerWeapon, levels: readonly number[]) =>
    levels.flatMap(level => [defeatEmote(weapon, level, false), defeatEmote(weapon, level, true)])
  if (isMobile()) {
    // The arena uses the shallow and raised-floor variants. Warm all four reactions before optional poses.
    return [...Object.values(weaponModels), ...playerWeapons.flatMap(weapon => defeatPoses(weapon, [0, 1])),
      ...playerWeapons.flatMap(armedPoses), knockdownEmote]
  }
  return [...Object.values(weaponModels), ...playerWeapons.flatMap(weapon => [
    ...armedPoses(weapon), ...defeatPoses(weapon, defeatDepths.map((_, level) => level))
  ]), knockdownEmote]
}

const carryScale = 0.85
// Calibrated from the Explorer right-hand anchor with the avatar standing.
const carryRotation = Quaternion.create(-0.335573, 0.126827, 0.933204, 0.020898)
// The weapon's model origin sits just inside the trigger wrist in the authored poses.
const gripOffset = Vector3.create(-0.015, -0.020, 0.010)
const recoilSeconds: Record<PlayerWeapon, number> = {
  rocket: 16 / 30,
  ice: 14 / 30,
  flame: 21 / 30,
  tesla: 12 / 30
}
let heldWeapon: Entity | undefined
let handAnchor: Entity | undefined
let equippedWeapon: PlayerWeapon | undefined
let requestedPose: WeaponPose | undefined
let armPose = false
let poseRequest = 0
let defeatCommand = Promise.resolve()
let activeDefeat: PlayerDefeatPlayback | undefined
let observingDefeat = false
let defeatAnchors: { head: Entity; foot: Entity } | undefined
const defeatHashes = new Map<string, string>()

export type PlayerDefeatPlayback = {
  readonly src: string
  readonly loop: boolean
  state: 'loading' | 'queued' | 'playing' | 'finished' | 'interrupted' | 'failed'
}

export function preparePlayerDefeat() {
  if (observingDefeat) return
  observingDefeat = true
  if (isMobile()) playerIsDown()
  void Promise.resolve().then(() => getSceneInformation({})).then(({ content }) => {
    for (const { file, hash } of content) {
      if (file.startsWith('assets/animations/player-defeats/')) defeatHashes.set(file, hash)
    }
  }).catch(() => { /* Clients without content metadata use the accepted-playback timing fallback. */ })
  AvatarEmoteCommand.onChange(engine.PlayerEntity, command => {
    const playback = activeDefeat
    if (!playback || !command) return
    const hash = defeatHashes.get(playback.src)
    if (!hash || !command.emoteUrn.startsWith('urn:decentraland:off-chain:scene-emote:') ||
      !command.emoteUrn.endsWith('-' + hash + '-' + String(playback.loop))) return

    const state = command.state ?? EmoteState.ES_STARTED
    if (state === EmoteState.ES_STARTED && (playback.state === 'loading' || playback.state === 'queued')) {
      playback.state = 'playing'
    } else if (playback.state === 'playing') {
      if (state === EmoteState.ES_FINISHED) playback.state = 'finished'
      if (state === EmoteState.ES_INTERRUPTED) playback.state = 'interrupted'
    }
  })
}

export function playerIsDown(): boolean | undefined {
  if (!defeatAnchors) {
    const head = engine.addEntity()
    const foot = engine.addEntity()
    Transform.create(head)
    Transform.create(foot)
    AvatarAttach.create(head, { anchorPointId: AvatarAnchorPointType.AAPT_HEAD })
    AvatarAttach.create(foot, { anchorPointId: AvatarAnchorPointType.AAPT_RIGHT_FOOT })
    defeatAnchors = { head, foot }
    return
  }
  const head = Transform.getOrNull(defeatAnchors.head)?.position
  const foot = Transform.getOrNull(defeatAnchors.foot)?.position
  if (!head || !foot || Vector3.lengthSquared(head) === 0 || Vector3.lengthSquared(foot) === 0) return
  const body = Vector3.subtract(head, foot)
  const length = Vector3.length(body)
  // Compare bone heights so the check works on slopes and at different avatar scales.
  if (length > 0.45) return Math.abs(body.y) / length < 0.35
}

function playWeaponPose(pose: WeaponPose) {
  if (!equippedWeapon || activeDefeat) return
  requestedPose = pose
  const request = ++poseRequest
  const src = weaponEmote(equippedWeapon, pose)
  const play = async () => {
    if (isMobile() && request !== poseRequest) return
    try {
      const result = await triggerSceneEmote({
        src,
        loop: pose === 'ready' || pose === 'move',
        mask: AvatarMask.AM_UPPER_BODY
      })
      if (request === poseRequest && result?.success) armPose = true
      else if (!isMobile() && !equippedWeapon && !activeDefeat && result?.success) void stopEmote({})
    } catch (error) {
      console.error('Could not play player weapon animation', error)
    }
  }
  // Keep mobile weapon requests from arriving after the full-body defeat.
  if (isMobile()) defeatCommand = defeatCommand.then(play)
  else void play()
}

export function playPlayerWeaponRecoil() {
  if (!equippedWeapon) return 0
  playWeaponPose('move-fire')
  return recoilSeconds[equippedWeapon]
}

export function readyPlayerWeapon(moving = false) {
  const pose = moving ? 'move' : 'ready'
  if (requestedPose !== pose) playWeaponPose(pose)
}

export function playPlayerKnockdown() {
  const request = ++poseRequest
  requestedPose = undefined
  armPose = false
  const play = async () => {
    if (isMobile() && request !== poseRequest) return
    try {
      if (typeof stopEmote === 'function') await stopEmote({})
      if (request === poseRequest) await triggerSceneEmote({ src: knockdownEmote, loop: false })
    } catch (error) {
      console.error('Could not play player knockdown', error)
    }
  }
  if (isMobile()) defeatCommand = defeatCommand.then(play)
  else void play()
}

export function playPlayerDefeat(weapon: PlayerWeapon, level: number, hold = false): PlayerDefeatPlayback {
  preparePlayerDefeat()
  const playback: PlayerDefeatPlayback = { src: defeatEmote(weapon, level, hold), loop: hold, state: 'loading' }
  const clearPreviousPose = !hold && (!isMobile() || !activeDefeat)
  activeDefeat = playback
  poseRequest++
  requestedPose = undefined
  armPose = false

  // A slow fall request must finish before Explorer can receive the looping ground pose.
  defeatCommand = defeatCommand.then(async () => {
    if (activeDefeat !== playback) return
    try {
      if (clearPreviousPose && typeof stopEmote === 'function') {
        await stopEmote({}).catch(error => console.error('Could not clear pose before player defeat', error))
        if (activeDefeat !== playback) return
      }
      const result = await triggerSceneEmote({ src: playback.src, loop: playback.loop })
      // Godot can dispatch the emote without returning a payload. Confirm its start
      // through the lifecycle event or the avatar's pose after an accepted request.
      const accepted = result?.success ?? isMobile()
      if (activeDefeat === playback) {
        if (playback.state === 'loading') playback.state = accepted ? 'queued' : 'failed'
      } else if (accepted && !activeDefeat) {
        // A rematch can start while the client is still loading the old clip.
        if (equippedWeapon) {
          requestedPose = undefined
          readyPlayerWeapon()
        } else if (typeof stopEmote === 'function') await stopEmote({})
      }
    } catch (error) {
      if (activeDefeat === playback && playback.state === 'loading') playback.state = 'failed'
      console.error('Could not play player defeat', error)
    }
  })
  return playback
}

export function clearPlayerDefeat() {
  if (!activeDefeat) return
  activeDefeat = undefined
  poseRequest++
  if (isMobile()) {
    defeatCommand = defeatCommand.then(async () => {
      if (!activeDefeat && typeof stopEmote === 'function') await stopEmote({})
    }).catch(error => console.error('Could not clear player defeat', error))
    return
  }
  if (typeof stopEmote === 'function') void stopEmote({})
}

// Call from the player's loadout selection when the chosen weapon is confirmed.
export function equipPlayerWeapon(weapon: PlayerWeapon) {
  if (equippedWeapon !== weapon) {
    equippedWeapon = weapon
    requestedPose = undefined
    readyPlayerWeapon()
  }
  const src = mobileModel(weaponModels[weapon])
  if (heldWeapon !== undefined) {
    const model = GltfContainer.getMutable(heldWeapon)
    if (model.src !== src) model.src = src
    VisibilityComponent.createOrReplace(heldWeapon, { visible: true })
    return
  }

  const anchor = engine.addEntity()
  handAnchor = anchor
  Name.create(anchor, { value: 'Right Hand Weapon Anchor' })
  Transform.create(anchor)
  AvatarAttach.create(anchor, {
    anchorPointId: AvatarAnchorPointType.AAPT_RIGHT_HAND
  })

  heldWeapon = engine.addEntity()
  Name.create(heldWeapon, { value: 'Equipped Player Weapon' })
  Transform.create(heldWeapon, {
    scale: Vector3.create(carryScale, carryScale, carryScale),
    rotation: carryRotation,
    parent: anchor
  })
  GltfContainer.create(heldWeapon, {
    src,
    visibleMeshesCollisionMask: ColliderLayer.CL_NONE,
    invisibleMeshesCollisionMask: ColliderLayer.CL_NONE
  })

}

export function clearPlayerWeapon() {
  if (equippedWeapon) {
    equippedWeapon = undefined
    requestedPose = undefined
    armPose = false
    if (!activeDefeat) {
      const request = ++poseRequest
      defeatCommand = defeatCommand.then(async () => {
        if (request === poseRequest && typeof stopEmote === 'function') await stopEmote({})
      }).catch(error => console.error('Could not clear player weapon pose', error))
    }
  }
  if (heldWeapon !== undefined) VisibilityComponent.createOrReplace(heldWeapon, { visible: false })
}

function weaponPose(weapon: PlayerWeapon, recoil: number, target?: Vector3, aimWeight = 1) {
  if (handAnchor === undefined) return
  const hand = Transform.getOrNull(handAnchor)
  const avatar = Transform.getOrNull(engine.PlayerEntity)
  if (!hand || !avatar || Vector3.lengthSquared(hand.position) < 0.001) return

  // Explorer reports the attachment position in world axes and its rotation relative to the avatar.
  const wrist = Vector3.add(avatar.position, hand.position)
  const handRotation = Quaternion.multiply(avatar.rotation, hand.rotation)
  const inverseHand = Quaternion.create(-handRotation.x, -handRotation.y, -handRotation.z, handRotation.w)
  const readyRotation = armPose ? avatar.rotation : Quaternion.multiply(handRotation, carryRotation)
  let worldRotation = readyRotation
  const offset = armPose ? Vector3.rotate(gripOffset, worldRotation) : Vector3.Zero()
  const grip = Vector3.add(wrist, offset)
  const muzzle = Vector3.scale(muzzlePositions[weapon], carryScale)
  if (target) {
    const toward = Vector3.subtract(target, grip)
    if (Vector3.lengthSquared(toward) >= 0.01) {
      const forward = Vector3.normalize(toward)
      const up = Math.abs(forward.y) > 0.98 ? Vector3.Forward() : Vector3.Up()
      const boreOffset = Vector3.create(muzzle.x, muzzle.y, 0)
      worldRotation = Quaternion.lookRotation(forward, up)
      // Aim from the barrel axis, which sits above the grip pivot.
      for (let i = 0; i < 2; i++) {
        const bore = Vector3.add(grip, Vector3.rotate(boreOffset, worldRotation))
        worldRotation = Quaternion.lookRotation(Vector3.subtract(target, bore), up)
      }
      if (aimWeight < 1) worldRotation = Quaternion.slerp(readyRotation, worldRotation, aimWeight)
    }
  }

  // The custom clip moves both wrists. Apply model kick only while using the fallback hold.
  const kick = armPose ? 0 : -0.10 * recoil
  const shift = Vector3.rotate(Vector3.create(0, 0, kick), worldRotation)
  muzzle.z += kick
  return {
    rotation: Quaternion.multiply(inverseHand, worldRotation),
    position: Vector3.rotate(Vector3.add(offset, shift), inverseHand),
    muzzle: Vector3.add(grip, Vector3.rotate(muzzle, worldRotation))
  }
}

export function setWeaponRecoil(amount: number, weapon?: PlayerWeapon, target?: Vector3, aimWeight = 1) {
  if (heldWeapon === undefined || !equippedWeapon) return
  const tr = Transform.getMutable(heldWeapon)
  const pose = weaponPose(weapon ?? equippedWeapon, amount, target, aimWeight)
  if (!pose) return
  tr.position = pose.position
  tr.rotation = pose.rotation
}

export function getAimedPlayerMuzzle(weapon: PlayerWeapon, target: Vector3, recoil: number) {
  return weaponPose(weapon, recoil, target)?.muzzle
}

const muzzlePositions: Record<PlayerWeapon, Vector3> = {
  flame: Vector3.create(0.004, 0.227, 0.892),
  ice: Vector3.create(0.002, 0.200, 0.800),
  rocket: Vector3.create(-0.002, 0.191, 0.736),
  tesla: Vector3.create(-0.004, 0.196, 0.746)
}

// Gameplay rays use scene coordinates. The flash follows the rendered hand and model.
export function getWeaponMuzzle(weapon: PlayerWeapon) {
  return heldWeapon === undefined ? undefined : { parent: heldWeapon, position: muzzlePositions[weapon] }
}
