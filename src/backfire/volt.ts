import { Animator, ColliderLayer, engine, Entity, GltfContainer, GltfNodeModifiers, Transform, VisibilityComponent } from '@dcl/sdk/ecs'
import { Quaternion, Vector3 } from '@dcl/sdk/math'
import { clamp01, point, Point, Side, wardenVoltStrikeSeconds } from './rules'
import type { WardenMotion, WreckageSite } from './wardenMotion'

type Rig = Pick<WardenMotion, 'chest' | 'frame' | 'socket' | 'hitVolumes'>
type Smoke = (from: Point, to: Point, size: number, life: number, cast?: number) => void
type Bolt = { entity: Entity; visible: boolean }
type Discharge = { from: Point; to: Point; ultimate: boolean; cast?: number; remaining: number }
type Panel = 'chest' | Side
type Charge = { at: Point; panel?: Panel; ultimate: boolean; remaining: number; age: number; smokeStep: number }
type BodyArc = { panel?: Panel; from: [number, number]; to: [number, number]; width: number }

const boltModel = 'assets/Backfire/Fx/volt-arc.glb'
const normalAftershock = 0.45
const chargeFadeSeconds = 0.14
const coilBurstSeconds = 0.42
const playerShockSeconds = 1.0
const playerArcPaths = [
  { from: point(-0.39, 0.18, 0.20), to: point(0.36, -0.53, 0.17), width: 0.44 },
  { from: point(-0.24, -0.52, -0.18), to: point(0.30, 0.10, -0.25), width: 0.37 },
  { from: point(-0.35, -0.09, 0.38), to: point(0.29, -0.22, -0.28), width: 0.31 }
]
const wreckageLinks = [[0, 4], [1, 4], [2, 5], [3, 5], [0, 5], [3, 2]] as const
const panels: Panel[] = ['chest', 'L', 'R']
const hitArcs: BodyArc[] = [
  { from: [-2.25, 1.25], to: [2.3, -0.95], width: 1.24 },
  { from: [-1.9, 0], to: [-0.45, -1.8], width: 0.9 },
  { from: [0.55, 0.35], to: [2.15, 1.85], width: 0.88 }
]
const ultimateArcs: BodyArc[] = [
  { panel: 'chest', from: [-3.3, 1.8], to: [3.25, -1.35], width: 1.8 },
  { panel: 'chest', from: [-2.6, -2.9], to: [2.35, -1.65], width: 1.48 },
  { panel: 'chest', from: [-2, 0.6], to: [0.15, 3.35], width: 1.27 },
  { panel: 'chest', from: [0.9, 0.9], to: [3.6, 2.65], width: 1.2 },
  { panel: 'L', from: [-1.55, -1.35], to: [1.8, 1.4], width: 1.42 },
  { panel: 'R', from: [1.55, -1.55], to: [-1.65, 1.25], width: 1.42 }
]

export class VoltFX {
  private readonly playerTrail = this.bolt()
  private readonly wardenTrail = this.bolt()
  private readonly coilBolt = this.bolt()
  private coilTime = 0
  private readonly arcs = ultimateArcs.map(() => this.bolt())
  private playerShot?: Discharge
  private wardenShot?: Discharge
  private charge?: Charge
  private playerArcs?: Bolt[]
  private wreckageArcs?: Bolt[]
  private playerShockRemaining = 0

  constructor(private readonly smoke: Smoke) {}

  private bolt(): Bolt {
    const entity = engine.addEntity()
    Transform.create(entity)
    VisibilityComponent.create(entity, { visible: false })
    GltfContainer.create(entity, { src: boltModel, visibleMeshesCollisionMask: ColliderLayer.CL_NONE,
      invisibleMeshesCollisionMask: ColliderLayer.CL_NONE })
    GltfNodeModifiers.create(entity, { modifiers: [{ path: '', castShadows: false }] })
    Animator.create(entity, { states: [{ clip: 'Crackle', playing: false, loop: true }] })
    return { entity, visible: false }
  }

  private visible(bolt: Bolt, visible: boolean) {
    if (bolt.visible === visible) return
    bolt.visible = visible
    VisibilityComponent.getMutable(bolt.entity).visible = visible
    Animator.getMutable(bolt.entity).states[0].playing = visible
  }

  private connect(bolt: Bolt, from: Point, to: Point, width: number, roll = 0, facing?: Point) {
    const delta = Vector3.subtract(to, from)
    const length = Vector3.length(delta)
    if (length < 0.035) {
      this.visible(bolt, false)
      return
    }
    const axis = Vector3.scale(delta, 1 / length)
    // The mesh is three-dimensional with its endpoints at local Y = 0 and 1.
    const rotation = facing
      ? Quaternion.lookRotation(facing, axis)
      : Quaternion.fromToRotation(Vector3.Up(), axis, Vector3.Right())
    const tr = Transform.getMutable(bolt.entity)
    tr.position = from
    tr.rotation = roll ? Quaternion.multiply(rotation, Quaternion.fromEulerDegrees(0, roll, 0)) : rotation
    tr.scale = point(width, length, width)
    this.visible(bolt, true)
  }

  strike(from: Point, to: Point, ultimate: boolean, cast?: number) {
    const firingArm = cast !== undefined
    const hold = firingArm ? wardenVoltStrikeSeconds(ultimate) : 0.18
    const previous = firingArm ? this.wardenShot : this.playerShot
    const fresh = !previous || previous.cast !== cast
    const shot = { from, to, ultimate, remaining: hold, cast }
    if (firingArm) this.wardenShot = shot
    else this.playerShot = shot
    if (fresh) {
      const vent = Vector3.lerp(from, to, 0.12)
      this.smoke(vent, Vector3.add(vent, point(0, firingArm ? 1.2 : 0.7, 0)), firingArm ? 1.0 : 0.66, 0.58, cast)
    }
    if (firingArm) {
      this.smoke(to, Vector3.add(to, point(0, ultimate ? 2.3 : 1.4, 0)), ultimate ? 1.25 : 0.78, 0.78, cast)
      return
    }
    const remaining = ultimate ? 0 : hold + normalAftershock
    if (this.charge && this.charge.ultimate === ultimate) {
      this.charge.at = to
      this.charge.remaining = remaining
      this.charge.panel = undefined
    } else {
      if (this.charge) this.stopCharge()
      this.charge = { at: to, ultimate, remaining, age: 0, smokeStep: -1 }
    }
  }

  shockPlayer(anchor: Entity, duration = playerShockSeconds) {
    this.playerArcs ??= playerArcPaths.map(() => {
      const bolt = this.bolt()
      Transform.getMutable(bolt.entity).parent = anchor
      return bolt
    })
    this.playerShockRemaining = duration
    this.updatePlayerShock(0)
  }

  private updatePlayerShock(dt: number) {
    if (!this.playerArcs || this.playerShockRemaining <= 0) return
    this.playerShockRemaining -= dt
    if (this.playerShockRemaining <= 0) {
      this.stopPlayerShock()
      return
    }
    const fade = clamp01(this.playerShockRemaining / 0.22)
    for (const [i, bolt] of this.playerArcs.entries()) {
      const { from, to, width } = playerArcPaths[i]
      this.connect(bolt, from, to, width * fade)
    }
  }

  private stopPlayerShock() {
    this.playerShockRemaining = 0
    for (const bolt of this.playerArcs ?? []) this.visible(bolt, false)
  }

  private drawCharge(dt: number, rig: Rig, camera: Point, strength: number) {
    const charge = this.charge!
    const chest = rig.chest
    const anchors = {
      chest,
      L: Vector3.lerp(rig.socket('L'), rig.socket('L', true), 0.5),
      R: Vector3.lerp(rig.socket('R'), rig.socket('R', true), 0.5)
    }
    if (!charge.panel) charge.panel = panels.reduce((best, panel) =>
      Vector3.distanceSquared(anchors[panel], charge.at) < Vector3.distanceSquared(anchors[best], charge.at) ? panel : best)

    const sightline = Vector3.subtract(camera, chest)
    const distance = Vector3.length(sightline)
    const view = distance > 0.01 ? Vector3.scale(sightline, 1 / distance) : Vector3.Forward()
    const screenRight = Math.abs(view.y) > 0.995
      ? Vector3.normalize(Vector3.cross(Vector3.Forward(), view))
      : Vector3.normalize(Vector3.cross(Vector3.Up(), view))
    const screenUp = Vector3.cross(view, screenRight)

    // Place the bolts in front of the whole pose, including any outstretched armor.
    const front = rig.hitVolumes().reduce((depth, volume) =>
      Math.max(depth, Vector3.dot(Vector3.subtract(volume.center, chest), view) + volume.radius), 0)
    const planeDistance = Math.max(0.01, distance - front - 1.25)
    const scale = planeDistance / Math.max(0.01, distance)
    const project = (at: Point) => Vector3.lerp(camera, at,
      planeDistance / Math.max(0.01, Vector3.dot(Vector3.subtract(camera, at), view)))
    const place = (center: Point, [x, y]: [number, number]) => Vector3.add(center, Vector3.add(
      Vector3.scale(screenRight, x * scale), Vector3.scale(screenUp, y * scale)))

    charge.age += dt
    const layout = charge.ultimate ? ultimateArcs : hitArcs
    const fade = 0.46 + strength * 0.54
    for (const [i, arc] of layout.entries()) {
      const center = project(anchors[arc.panel ?? charge.panel])
      this.connect(this.arcs[i], place(center, arc.from), place(center, arc.to), arc.width * scale * fade, 0, view)
    }

    const smokeStep = Math.floor(charge.age / (charge.ultimate ? 0.20 : 0.30))
    const emittingSmoke = charge.ultimate ? strength >= 0.5 : charge.remaining > chargeFadeSeconds
    if (smokeStep !== charge.smokeStep && emittingSmoke) {
      charge.smokeStep = smokeStep
      const smokePanel = charge.ultimate ? panels[smokeStep % panels.length] : charge.panel
      const drift = Vector3.scale(screenRight, 0.34 * Math.sin(smokeStep * 2.4))
      const start = project(anchors[smokePanel])
      const end = Vector3.add(Vector3.add(start, drift), point(0, charge.ultimate ? 2.8 : 1.75, 0))
      this.smoke(start, end, charge.ultimate ? 1.9 : 1.12, charge.ultimate ? 1.02 : 0.72)
    }
  }

  private updateCoil(dt: number, camera: Point, rig?: Rig, side?: Side) {
    if (!rig || !side || this.wardenShot) {
      this.coilTime = 0
      this.visible(this.coilBolt, false)
      return
    }

    this.coilTime -= dt
    if (this.coilTime <= 0) this.coilTime = coilBurstSeconds + 0.88 + Math.random() * 0.62
    if (this.coilTime > coilBurstSeconds) {
      this.visible(this.coilBolt, false)
      return
    }

    const mount = rig.socket(side)
    const muzzle = rig.socket(side, true, 'tesla')
    const axis = Vector3.subtract(muzzle, mount)
    const length = Vector3.length(axis)
    if (length < 0.05) {
      this.visible(this.coilBolt, false)
      return
    }

    const direction = Vector3.scale(axis, 1 / length)
    const towardCamera = Vector3.subtract(camera, Vector3.lerp(mount, muzzle, 0.5))
    const perpendicular = Vector3.subtract(towardCamera, Vector3.scale(direction, Vector3.dot(towardCamera, direction)))
    const up = Math.abs(direction.y) < 0.95 ? Vector3.Up() : Vector3.Right()
    const radial = Vector3.normalize(Vector3.lengthSquared(perpendicular) > 0.0001
      ? perpendicular : Vector3.cross(direction, up))
    // Clear the widest armor rim even when the camera looks along the barrel.
    const surface = Vector3.scale(radial, length * 0.44)
    const sweep = Vector3.scale(Vector3.cross(direction, radial), length * 0.12)
    const from = Vector3.add(Vector3.lerp(mount, muzzle, 0.32), Vector3.add(surface, sweep))
    const to = Vector3.add(Vector3.lerp(mount, muzzle, 0.70), Vector3.subtract(surface, sweep))
    this.connect(this.coilBolt, from, to, length * 0.205, 0, radial)
  }

  update(dt: number, camera: Point, rig?: Rig, playerMuzzle?: (at: Point) => Point, hitPulse = 0, coilSide?: Side) {
    this.updatePlayerShock(dt)
    this.updateCoil(dt, camera, rig, coilSide)
    if (this.playerShot) {
      const shot = this.playerShot
      const from = playerMuzzle ? playerMuzzle(shot.to) : shot.from
      if ((shot.ultimate && hitPulse <= 0) || !this.drawTrail(this.playerTrail, shot, from, dt)) {
        this.visible(this.playerTrail, false)
        this.playerShot = undefined
      }
    }
    if (this.wardenShot) {
      const shot = this.wardenShot
      const from = rig ? rig.socket(rig.frame().left === 'tesla' ? 'L' : 'R', true) : shot.from
      if (!this.drawTrail(this.wardenTrail, shot, from, dt)) this.wardenShot = undefined
    }
    const charge = this.charge
    if (charge) {
      if (!charge.ultimate) charge.remaining -= dt
      const strength = charge.ultimate ? hitPulse : clamp01(charge.remaining / chargeFadeSeconds)
      if (rig && strength > 0) this.drawCharge(dt, rig, camera, strength)
      else this.stopCharge()
    }
  }

  private drawTrail(bolt: Bolt, shot: Discharge, from: Point, dt: number) {
    if (shot.remaining <= 0) {
      this.visible(bolt, false)
      return false
    }
    const width = Math.min(3.0, Math.max(0.85, Vector3.distance(from, shot.to) * 0.22))
    this.connect(bolt, from, shot.to, width * (shot.ultimate ? 1.65 : 1))
    shot.remaining -= dt
    return true
  }

  drawWreckage(sites: readonly WreckageSite[], age: number, strength: number) {
    this.wreckageArcs ??= Array.from({ length: 3 }, () => this.bolt())
    const beat = age / 0.48
    const step = Math.floor(beat)
    const fraction = beat - step
    for (const [i, bolt] of this.wreckageArcs.entries()) {
      const [a, b] = wreckageLinks[(step + i * 2) % wreckageLinks.length]
      const from = Vector3.add(sites[a].at, point(0, sites[a].size * 0.38, 0))
      const to = Vector3.add(sites[b].at, point(0, sites[b].size * 0.32, 0))
      const width = strength * (0.36 + 0.34 * Math.sin(Math.PI * fraction))
      this.connect(bolt, from, to, width, 19 * i + 65 * fraction)
    }
  }

  hideWreckage() {
    for (const bolt of this.wreckageArcs ?? []) this.visible(bolt, false)
  }

  private stopCharge() {
    this.charge = undefined
    for (const bolt of this.arcs) this.visible(bolt, false)
  }

  clear(cast?: number) {
    if (this.wardenShot && (cast === undefined || this.wardenShot.cast === cast)) {
      this.wardenShot = undefined
      this.visible(this.wardenTrail, false)
    }
    if (cast === undefined) {
      this.stopPlayerShock()
      this.coilTime = 0
      this.visible(this.coilBolt, false)
      this.playerShot = undefined
      this.visible(this.playerTrail, false)
      if (this.charge) this.stopCharge()
    }
  }
}
