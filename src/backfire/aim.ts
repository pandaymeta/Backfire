import {
  ColliderLayer, engine, Entity, InputAction, inputSystem, PointerEventType, PrimaryPointerInfo,
  Raycast, RaycastQueryType, RaycastResult, Transform
} from '@dcl/sdk/ecs'
import { Vector3 } from '@dcl/sdk/math'
import { distanceXZ, point, Point, raySphere } from './rules'
import type { WardenMotion } from './wardenMotion'

const mask = ColliderLayer.CL_PHYSICS | ColliderLayer.CL_POINTER
const arenaPerimeterName = 'Arena Perimeter Collider'
export const reticleTints = {
  ready: [0.48, 1, 0.28],
  cooldown: [1, 0.54, 0.16],
  unavailable: [1, 1, 1]
} as const
const rejectedShotSeconds = 1.15
const orbitDragPixels = 8
const shotGraceSeconds = 0.25
type Cursor = { x: number; y: number }
export type Hover = { at: Point; source: Point; status: 'ready' | 'far' | 'blocked' | 'cooldown' }

type AimTarget = Hover & { camera: Point }

export class Aim {
  private rays = [engine.addEntity(), engine.addEntity()]
  private pending?: { id: number; lengths: number[]; at: Point }
  private nextSample = 0
  private sampleIndex = 0
  private blocked = true
  private lastSample?: Point
  private mouseDown?: Cursor & { time: number; travel: number; readyTarget?: AimTarget }
  private pointerDelta?: Cursor
  private rejectedShot?: { status: 'far' | 'cooldown'; until: number }
  hover?: AimTarget
  reticle?: { x: number; y: number; tint: readonly [number, number, number] }

  constructor(private readonly canAim: () => boolean) {
    for (const e of this.rays) Transform.create(e)
  }

  clear() {
    this.mouseDown = undefined
    this.hover = undefined
    this.lastSample = undefined
    this.pending = undefined
    this.nextSample = 0
    this.blocked = true
    this.hideGuide()
  }

  hideGuide() {
    this.reticle = undefined
    this.rejectedShot = undefined
  }

  get rejectedShotStatus() { return this.rejectedShot?.status }

  private checkOcclusion(at: Point, camera: Point, avatar: Point, time: number) {
    const results = this.rays.map(e => RaycastResult.getOrNull(e))
    if (this.pending && results.every(result => result?.timestamp === this.pending?.id)) {
      const { lengths, at } = this.pending
      // The virtual camera can aim through the movement boundary from outside the arena.
      const perimeter = engine.getEntityOrNullByName(arenaPerimeterName)
      this.blocked = results.some((result, i) => result?.hits.some(hit =>
        hit.length < lengths[i] - 0.12 && (perimeter == null || hit.entityId === undefined ||
          Transform.getOrNull(hit.entityId as Entity)?.parent !== perimeter)))
      this.lastSample = at
      this.pending = undefined
    }
    if (time < this.nextSample || this.pending && time - this.nextSample < 0.18) return
    this.nextSample = time + 0.049
    const id = ++this.sampleIndex
    const origins = [camera, avatar]
    const lengths = origins.map(origin => Vector3.distance(at, origin))
    this.pending = { id, lengths, at }
    for (const [i, e] of this.rays.entries()) {
      Transform.getMutable(e).position = origins[i]
      Raycast.createOrReplace(e, {
        direction: { $case: 'globalTarget', globalTarget: at },
        maxDistance: lengths[i],
        queryType: RaycastQueryType.RQT_QUERY_ALL,
        continuous: false,
        collisionMask: mask,
        timestamp: id
      })
    }
  }

  update(time: number, warden: WardenMotion, player: Point, range: number, ready: boolean, showGuide = true) {
    if (!this.canAim()) {
      this.clear()
      return
    }
    const pointer = PrimaryPointerInfo.getOrNull(engine.RootEntity)
    const camera = Transform.getOrNull(engine.CameraEntity)?.position
    const ray = pointer?.worldRayDirection
    const cursor = pointer?.screenCoordinates
    if (!camera || !ray || !cursor) {
      this.clear()
      return
    }
    const direction = Vector3.normalize(ray)
    const origin = point(player.x, player.y + 0.88, player.z)
    const hits = warden.hitVolumes().map(h => raySphere(camera, direction, h.center, h.radius))
    const t = Math.min(...hits)
    const previous = this.hover
    const previousReticle = this.reticle
    this.hover = undefined
    if (t < Infinity) {
      const at = Vector3.add(camera, Vector3.scale(direction, t))
      this.checkOcclusion(at, camera, origin, time)
      const covered = this.lastSample && Vector3.distance(this.lastSample, at) <= 2.4
      const status = distanceXZ(player, at) > range ? 'far' : !covered || this.blocked ? 'blocked' : ready ? 'ready' : 'cooldown'
      this.hover = { at, source: origin, status, camera: point(camera.x, camera.y, camera.z) }
    }

    const hover = this.hover
    const status = hover?.status
    // A press can arrive just after the last green reticle was drawn.
    const readyTarget = status === 'ready' ? hover :
      previous?.status === 'ready' && previousReticle &&
      Math.hypot(cursor.x - previousReticle.x, cursor.y - previousReticle.y) <= orbitDragPixels ? previous : undefined
    const click = this.readClick(time, cursor, readyTarget, pointer.screenDelta)
    let shot: AimTarget | undefined
    if (click && ready) {
      if (status === 'ready') shot = hover
      else if (click.readyTarget && status !== 'far' && !this.blocked &&
        time - click.time <= shotGraceSeconds && distanceXZ(player, click.readyTarget.at) <= range) {
        shot = click.readyTarget
      }
    }
    if (this.rejectedShot && (status !== this.rejectedShot.status || time >= this.rejectedShot.until)) {
      this.rejectedShot = undefined
    }
    if (click && !shot && (status === 'far' || status === 'cooldown')) {
      this.rejectedShot = { status, until: time + rejectedShotSeconds }
    }

    if ((showGuide || this.rejectedShot) && hover) {
      const onTarget = hover.status === 'ready' || hover.status === 'cooldown'
      const tint = hover.status === 'ready' ? reticleTints.ready : onTarget ? reticleTints.cooldown : reticleTints.unavailable
      this.reticle = { x: cursor.x, y: cursor.y, tint }
    } else this.hideGuide()

    return shot
  }

  private readClick(time: number, cursor: Cursor, readyTarget: AimTarget | undefined, delta?: Cursor) {
    // PrimaryPointerInfo can retain the same delta across scene ticks.
    const movement = delta !== this.pointerDelta && delta ? Math.hypot(delta.x, delta.y) : 0
    this.pointerDelta = delta
    if (inputSystem.isTriggered(InputAction.IA_POINTER, PointerEventType.PET_DOWN)) {
      this.mouseDown = this.hover || readyTarget ? { x: cursor.x, y: cursor.y, time, travel: 0, readyTarget } : undefined
    } else if (this.mouseDown) this.mouseDown.travel += movement

    const held = this.mouseDown
    if (!held || !inputSystem.isTriggered(InputAction.IA_POINTER, PointerEventType.PET_UP)) return
    this.mouseDown = undefined
    const moved = Math.max(held.travel, Math.hypot(cursor.x - held.x, cursor.y - held.y))
    return moved <= orbitDragPixels ? held : undefined
  }
}

