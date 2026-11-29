import {
  ColliderLayer, engine, Entity, InputAction, inputSystem, PointerEventType, PrimaryPointerInfo,
  Raycast, RaycastQueryType, RaycastResult, Transform, UiCanvasInformation
} from '@dcl/sdk/ecs'
import { Quaternion, Vector2, Vector3 } from '@dcl/sdk/math'
import { isMobile } from '@dcl/sdk/platform'
import { distanceXZ, point, Point, raySphere } from './rules'
import type { WardenMotion, WeakPointPart } from './wardenMotion'

const mask = ColliderLayer.CL_PHYSICS | ColliderLayer.CL_POINTER
const arenaPerimeterName = 'Arena Perimeter Collider'
export const reticleTints = {
  ready: [0.48, 1, 0.28],
  cooldown: [1, 0.54, 0.16],
  unavailable: [1, 1, 1]
} as const
const rejectedShotSeconds = 1.15
const aimGracePixels = 8
const shotGraceSeconds = 0.12
const lockSightMaxAge = 0.30
const lockSightToleranceSquared = 1.25 ** 2
const lockSurfacePadding = 0.04
// The mobile Explorer renders scene cameras at a fixed 60° vertical field of view.
const mobileCameraLens = Math.tan(30 * Math.PI / 180)
export type Hover = { at: Point; source: Point; status: 'ready' | 'far' | 'blocked' | 'cooldown' }

type ShotLine = Pick<Hover, 'at' | 'source'> & { camera: Point }
type AimTarget = Hover & { camera: Point }
type MobileAimTarget = AimTarget & { screen?: Vector2 }
type TargetStatus = AimTarget['status']
type HitVolume = ReturnType<WardenMotion['weakPointHitVolume']>

class ShotSight {
  private readonly rays = [engine.addEntity(), engine.addEntity()]
  private pending?: ShotLine & { id: number; lengths: number[]; when: number }
  private nextSample = 0
  private sampleIndex = 0
  lastSample?: ShotLine & { when: number }
  blocked = true

  constructor() {
    for (const ray of this.rays) Transform.create(ray)
  }

  clear() {
    this.lastSample = undefined
    this.pending = undefined
    this.nextSample = 0
    this.blocked = true
  }

  check(line: ShotLine, time: number) {
    const results = this.rays.map(e => RaycastResult.getOrNull(e))
    if (this.pending && results.every(result => result?.timestamp === this.pending?.id)) {
      const { lengths } = this.pending
      // The virtual camera can aim through the movement boundary from outside the arena.
      const perimeter = engine.getEntityOrNullByName(arenaPerimeterName)
      this.blocked = results.some((result, i) => result?.hits.some(hit =>
        hit.length < lengths[i] - 0.12 && (perimeter == null || hit.entityId === undefined ||
          Transform.getOrNull(hit.entityId as Entity)?.parent !== perimeter)))
      this.lastSample = this.pending
      this.pending = undefined
    }
    if (time < this.nextSample || this.pending && time - this.nextSample < 0.18) return
    this.nextSample = time + 0.049
    const id = ++this.sampleIndex
    const origins = [line.camera, line.source]
    const lengths = origins.map(origin => Vector3.distance(line.at, origin))
    this.pending = { ...line, id, lengths, when: time }
    for (const [i, e] of this.rays.entries()) {
      Transform.getMutable(e).position = origins[i]
      Raycast.createOrReplace(e, {
        direction: { $case: 'globalTarget', globalTarget: line.at },
        maxDistance: lengths[i],
        queryType: RaycastQueryType.RQT_QUERY_ALL,
        continuous: false,
        collisionMask: mask,
        timestamp: id
      })
    }
  }

  clearForLock(line: ShotLine, time: number) {
    const last = this.lastSample
    return !!last && !this.blocked && time - last.when <= lockSightMaxAge &&
      Vector3.distanceSquared(line.at, last.at) <= lockSightToleranceSquared &&
      Vector3.distanceSquared(line.source, last.source) <= lockSightToleranceSquared &&
      Vector3.distanceSquared(line.camera, last.camera) <= lockSightToleranceSquared
  }
}

function firstBossHit(from: Point, toward: Point, volumes: HitVolume[]) {
  const direction = Vector3.normalize(Vector3.subtract(toward, from))
  const distance = Math.min(...volumes.map(volume => raySphere(from, direction, volume.center, volume.radius)))
  return Number.isFinite(distance) ? Vector3.add(from, Vector3.scale(direction, distance)) : undefined
}

function projectMobileTarget(at: Point, camera: { position: Point; rotation: Quaternion }) {
  const { x, y, z, w } = camera.rotation
  const view = Vector3.rotate(Vector3.subtract(at, camera.position), Quaternion.create(-x, -y, -z, w))
  if (view.z <= 0) return undefined
  const canvas = UiCanvasInformation.getOrNull(engine.RootEntity)
  const width = canvas?.width || 1600
  const height = canvas?.height || 720
  const scale = height / (2 * view.z * mobileCameraLens)
  const screenX = width / 2 + view.x * scale
  const screenY = height / 2 - view.y * scale
  if (screenX < 0 || screenX > width || screenY < 0 || screenY > height) return undefined
  return { x: screenX, y: screenY }
}

export class Aim {
  private readonly sight = new ShotSight()
  private readonly weakPointSight = isMobile() ? new ShotSight() : undefined
  private trackedPart?: WeakPointPart
  private shownReadyAt = -Infinity
  private rejectedShot?: { status: Exclude<TargetStatus, 'ready'>; until: number }
  hover?: AimTarget
  reticle?: { x: number; y: number; tint: readonly [number, number, number] }

  constructor(private readonly canAim: () => boolean) {}

  clear() {
    this.hover = undefined
    this.sight.clear()
    this.weakPointSight?.clear()
    this.trackedPart = undefined
    this.hideGuide()
  }

  hideGuide() {
    this.reticle = undefined
    this.shownReadyAt = -Infinity
    this.rejectedShot = undefined
  }

  get rejectedShotStatus() { return this.rejectedShot?.status }

  update(time: number, warden: WardenMotion, player: Point, range: number, ready: boolean, showGuide = true,
    weakPoint?: WeakPointPart) {
    const camera = Transform.getOrNull(engine.CameraEntity)
    if (!this.canAim() || !camera) {
      this.clear()
      return
    }
    if (this.weakPointSight) return this.updateLock(time, warden, player, range, ready, camera, this.weakPointSight, weakPoint)

    const pointer = PrimaryPointerInfo.getOrNull(engine.RootEntity)
    const ray = pointer?.worldRayDirection
    const cursor = pointer?.screenCoordinates
    if (!ray || !cursor) {
      this.clear()
      return
    }
    const eye = camera.position
    const source = point(player.x, player.y + 0.88, player.z)
    const at = firstBossHit(eye, Vector3.add(eye, ray), warden.hitVolumes())
    const previous = this.hover
    const previousReticle = this.reticle
    const pressed = inputSystem.isTriggered(InputAction.IA_POINTER, PointerEventType.PET_DOWN)
    this.hover = undefined
    if (at) {
      this.sight.check({ at, camera: eye, source }, time)
      const last = this.sight.lastSample
      const covered = last && Vector3.distance(last.at, at) <= 2.4
      const status = distanceXZ(player, at) > range ? 'far' : !covered || this.sight.blocked ? 'blocked' :
        ready ? 'ready' : 'cooldown'
      this.hover = { at, source, status, camera: { ...eye } }
    }

    const hover = this.hover
    const status = hover?.status
    let shot: AimTarget | undefined
    if (pressed && ready) {
      if (status === 'ready') shot = hover
      // A click can land between the displayed green reticle and the next aim sample.
      else if (previous?.status === 'ready' && previousReticle && status !== 'far' && !this.sight.blocked &&
        time - this.shownReadyAt <= shotGraceSeconds &&
        Math.hypot(cursor.x - previousReticle.x, cursor.y - previousReticle.y) <= aimGracePixels &&
        distanceXZ(player, previous.at) <= range) {
        shot = { ...previous, source }
      }
    }
    this.updateRejected(time, status, pressed && !shot)

    if ((showGuide || this.rejectedShot) && hover) {
      const tint = status === 'ready' ? reticleTints.ready : status === 'cooldown' ? reticleTints.cooldown : reticleTints.unavailable
      this.reticle = { ...cursor, tint }
      if (status === 'ready') this.shownReadyAt = time
    } else this.hideGuide()
    return shot
  }

  private updateLock(time: number, warden: WardenMotion, player: Point, range: number, ready: boolean,
    camera: { position: Point; rotation: Quaternion }, weakSight: ShotSight, weakPoint?: WeakPointPart) {
    const eye = { ...camera.position }
    const source = point(player.x, player.y + 0.88, player.z)
    const volumes = warden.hitVolumes()
    const chest = firstBossHit(eye, warden.chest, volumes) ?? warden.chest
    const body = this.lockTarget(chest, camera, source, range, ready, time, this.sight)

    if (weakPoint !== this.trackedPart) {
      weakSight.clear()
      this.trackedPart = weakPoint
    }
    let weak: MobileAimTarget | undefined
    if (weakPoint && weakPoint !== 'torso') {
      const zone = warden.weakPointHitVolume(weakPoint)
      const at = firstBossHit(eye, zone.center, volumes)
      const radiusSquared = (zone.radius + lockSurfacePadding) ** 2
      // The same armor part must be exposed from both the camera and the player.
      if (at && Vector3.distanceSquared(at, zone.center) <= radiusSquared) {
        const front = firstBossHit(source, at, volumes)
        if (!front || Vector3.distance(source, front) >= Vector3.distance(source, at) - lockSurfacePadding ||
          Vector3.distanceSquared(front, zone.center) <= radiusSquared) {
          weak = this.lockTarget(at, camera, source, range, ready, time, weakSight)
        }
      }
    }

    const target = weak?.status === 'ready' || weak?.status === 'cooldown' ? weak : body
    this.hover = target
    const tint = target.status === 'ready' ? reticleTints.ready : target.status === 'cooldown' ?
      reticleTints.cooldown : reticleTints.unavailable
    this.reticle = target.screen && { ...target.screen, tint }
    const pressed = inputSystem.isTriggered(InputAction.IA_PRIMARY, PointerEventType.PET_DOWN)
    const shot = pressed && target.status === 'ready' ? target : undefined
    this.updateRejected(time, target.status, pressed && !shot)
    return shot
  }

  private lockTarget(at: Point, camera: { position: Point; rotation: Quaternion }, source: Point, range: number,
    ready: boolean, time: number, sight: ShotSight): MobileAimTarget {
    const screen = projectMobileTarget(at, camera)
    const line = { at, camera: { ...camera.position }, source, screen }
    if (distanceXZ(source, at) > range) return { ...line, status: 'far' }
    if (!screen) return { ...line, status: 'blocked' }
    sight.check(line, time)
    const status = !sight.clearForLock(line, time) ? 'blocked' : ready ? 'ready' : 'cooldown'
    return { ...line, status }
  }

  private updateRejected(time: number, status: TargetStatus | undefined, rejected: boolean) {
    if (this.rejectedShot && (status !== this.rejectedShot.status || time >= this.rejectedShot.until)) {
      this.rejectedShot = undefined
    }
    if (rejected && (status === 'far' || status === 'cooldown' || status === 'blocked' && this.weakPointSight)) {
      this.rejectedShot = { status, until: time + rejectedShotSeconds }
    }
  }
}
