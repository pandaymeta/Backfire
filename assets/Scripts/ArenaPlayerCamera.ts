import {
  engine, Entity, InputAction, InputModifier, inputSystem, MainCamera, PointerLock, PrimaryPointerInfo, Transform, VirtualCamera
} from '@dcl/sdk/ecs'
import { Quaternion, Vector2, Vector3 } from '@dcl/sdk/math'
import { isMobile } from '@dcl/sdk/platform'
import { sceneBounds } from '../../src/sceneBounds'

const focusHeight = 1.2
const framingLift = 6.25
const mobileFramingLift = 9
const origin = Vector3.Zero()
const keyOrbitRate = 100
const mouseOrbitSensitivity = 0.22
const orbitSmoothingSeconds = 0.07
const maxOrbitRate = 230
const maxPendingTurn = 48
const orbitSettleDegrees = 0.035
const velocitySmoothingSeconds = 0.08
const teleportDistance = 8
const followSmoothingSeconds = 0.13
const heightSmoothingSeconds = 0.20
const followLeadSeconds = 0.078
const settleDistance = 0.018
const defaultZoom = 0.70
const mobileDefaultZoom = 0.53
const closestZoom = 0.23
const zoomSpeed = 0.65
const zoomSmoothingSeconds = 0.12
const cameraBoundaryInset = 0.5

function approach(current: number, target: number, dt: number, smoothing: number, tolerance: number) {
  const difference = target - current
  return Math.abs(difference) <= tolerance
    ? target
    : current + difference * (1 - Math.exp(-dt / smoothing))
}

function orbitBoundaryScale(pivot: number, offset: number, min: number, max: number) {
  if (offset > 0) return (max - cameraBoundaryInset - pivot) / offset
  if (offset < 0) return (min + cameraBoundaryInset - pivot) / offset
  return 1
}

export class ArenaPlayerCamera {
  private rig?: { follow: Entity; orbit: Entity }
  private lastPlayerPosition?: Vector3
  private playerVelocity = Vector3.Zero()
  private orbitYaw = 0
  private pendingTurn = 0
  private distanceScale?: number
  private zoomTarget?: number
  private appliedFramingLift?: number
  private pointerTravel = 0
  private pointerCaptured = false
  private pointerSample?: Vector2

  /**
   * @param sideOffset - Initial horizontal offset east of the player in metres
   * @param height - Vertical offset above the player in metres
   * @param backOffset - Initial horizontal offset south of the player in metres
   * @param fieldOfView - Vertical field of view in degrees
   */
  constructor(
    public src: string,
    public entity: Entity,
    public sideOffset: number = 0,
    public height: number = 32.174344222275316,
    public backOffset: number = 30.97,
    public fieldOfView: number = 54
  ) {}

  start() {
    VirtualCamera.createOrReplace(this.entity, {
      fov: this.fieldOfView,
      defaultTransition: { transitionMode: VirtualCamera.Transition.Time(3.8) }
    })
  }

  update(dt: number) {
    const player = Transform.getOrNull(engine.PlayerEntity)
    if (!player) return

    const firstUpdate = this.rig === undefined
    const { follow, orbit } = this.rig ??= this.createRig(player.position)

    const elapsed = Math.max(1 / 120, Math.min(dt, 0.1))
    this.updateFollow(follow, player.position, elapsed)

    const active = MainCamera.getOrNull(engine.CameraEntity)?.virtualCameraEntity === this.entity
    const input = InputModifier.getOrNull(engine.PlayerEntity)?.mode
    // The arena camera becomes active at the start of the intro blend.
    const canControl = active && !(input?.$case === 'standard' && input.standard.disableAll)
    this.updateOrbit(orbit, elapsed, canControl)
    const angle = this.orbitYaw * Math.PI / 180
    const sin = Math.sin(angle)
    const cos = Math.cos(angle)
    const offsetX = this.sideOffset * cos - this.backOffset * sin
    const offsetZ = -this.sideOffset * sin - this.backOffset * cos
    const offsetY = this.height - focusHeight
    const mobile = isMobile()
    const lift = mobile ? mobileFramingLift : framingLift
    let zoom = this.zoomTarget ?? (mobile ? mobileDefaultZoom : defaultZoom)
    if (canControl) {
      const zoomIn = Number(inputSystem.isPressed(InputAction.IA_ACTION_3))
      const zoomOut = Number(inputSystem.isPressed(InputAction.IA_ACTION_4))
      zoom = Math.max(closestZoom, Math.min(1, zoom + (zoomOut - zoomIn) * zoomSpeed * elapsed))
      this.zoomTarget = zoom
    }

    const center = Transform.get(follow).position
    const allowedScale = Math.max(0, Math.min(1,
      orbitBoundaryScale(center.x, offsetX, sceneBounds.minX, sceneBounds.maxX),
      orbitBoundaryScale(center.z, offsetZ, sceneBounds.minZ, sceneBounds.maxZ)
    ))
    const requestedScale = approach(this.distanceScale ?? zoom, zoom, elapsed, zoomSmoothingSeconds, 0.001)
    const scale = Math.min(allowedScale, requestedScale)
    if (firstUpdate || scale !== this.distanceScale || lift !== this.appliedFramingLift || !Transform.has(this.entity)) {
      const camera = Transform.getMutableOrNull(this.entity)
      const position = Vector3.create(this.sideOffset * scale, focusHeight + offsetY * scale, -this.backOffset * scale)
      const rotation = Quaternion.fromLookAt(Vector3.create(this.sideOffset, offsetY - lift, -this.backOffset), origin)
      if (firstUpdate || !camera) {
        Transform.createOrReplace(this.entity, { position, parent: orbit, rotation, scale: camera?.scale })
      } else {
        camera.position = position
        if (lift !== this.appliedFramingLift) camera.rotation = rotation
      }
      this.distanceScale = scale
      this.appliedFramingLift = lift
    }
  }

  private createRig(player: Vector3) {
    const follow = engine.addEntity()
    const orbit = engine.addEntity()
    Transform.create(follow, { position: Vector3.create(player.x, player.y, player.z) })
    Transform.create(orbit, { parent: follow })
    return { follow, orbit }
  }

  private updateOrbit(orbit: Entity, dt: number, canControl: boolean) {
    const right = Number(canControl && inputSystem.isPressed(InputAction.IA_ACTION_6))
    const left = Number(canControl && inputSystem.isPressed(InputAction.IA_ACTION_5))
    const captured = canControl && PointerLock.getOrNull(engine.CameraEntity)?.isPointerLocked === true
    const dragging = canControl && !captured && inputSystem.isPressed(InputAction.IA_POINTER)
    const sample = PrimaryPointerInfo.getOrNull(engine.RootEntity)?.screenDelta
    const delta = captured === this.pointerCaptured && sample !== this.pointerSample ? sample : undefined
    this.pointerCaptured = captured
    this.pointerSample = sample
    this.pointerTravel = dragging ? this.pointerTravel + Math.hypot(delta?.x ?? 0, delta?.y ?? 0) : 0
    if (!canControl) {
      this.pendingTurn = 0
      return
    }

    const mouseTurn = captured || this.pointerTravel > 8 ? (delta?.x ?? 0) * mouseOrbitSensitivity : 0
    const inputTurn = (right - left) * keyOrbitRate * dt + mouseTurn
    this.pendingTurn = Math.max(-maxPendingTurn, Math.min(maxPendingTurn, this.pendingTurn + inputTurn))
    if (this.pendingTurn === 0) return

    // Apply one damped yaw to the rig in the same update as follow and zoom.
    const settledTurn = approach(0, this.pendingTurn, dt, orbitSmoothingSeconds, orbitSettleDegrees)
    const step = Math.max(-maxOrbitRate * dt, Math.min(maxOrbitRate * dt, settledTurn))
    this.pendingTurn -= step
    this.orbitYaw = (this.orbitYaw + step) % 360
    Transform.getMutable(orbit).rotation = Quaternion.fromEulerDegrees(0, this.orbitYaw, 0)
  }

  private updateFollow(pivot: Entity, player: Vector3, dt: number) {
    const position = Transform.get(pivot).position
    const previous = this.lastPlayerPosition ?? player
    this.lastPlayerPosition = Vector3.create(player.x, player.y, player.z)
    if (Vector3.distanceSquared(player, position) > teleportDistance ** 2) {
      Transform.getMutable(pivot).position = this.lastPlayerPosition
      this.playerVelocity = Vector3.Zero()
      return
    }

    const measuredVelocity = Vector3.scale(Vector3.subtract(player, previous), 1 / dt)
    this.playerVelocity = Vector3.lerp(this.playerVelocity, measuredVelocity, 1 - Math.exp(-dt / velocitySmoothingSeconds))

    // Filter position without restarting a renderer tween or re-aiming the camera.
    const targetX = player.x + this.playerVelocity.x * followLeadSeconds
    const targetZ = player.z + this.playerVelocity.z * followLeadSeconds
    const blend = 1 - Math.exp(-dt / followSmoothingSeconds)
    const x = position.x + (targetX - position.x) * blend
    const y = approach(position.y, player.y, dt, heightSmoothingSeconds, settleDistance)
    const z = position.z + (targetZ - position.z) * blend
    if (Math.hypot(targetX - position.x, player.y - position.y, targetZ - position.z) > settleDistance) {
      Transform.getMutable(pivot).position = Vector3.create(x, y, z)
    }
  }
}
