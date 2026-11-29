import { Quaternion, Vector3 } from '@dcl/sdk/math'
import { motion, muzzleOffsets } from './motion'
import { arenaFloorY, center, clamp01, distanceXZ, point, Point, Side, Weapon, withinArena } from './rules'

export const wardenStandingY = arenaFloorY + 0.025
const trackWidth = 50
const idle = 'Idle'
const aimDistances = [5, 8, 12, 17, 23, 30, 39, 46] as const
const blendTime = 0.17
const heavyRelease = 0.74
const bracedRelease = 0.60
// Foot contacts measured as fractions of the shared locomotion clips.
const runFootPlants = [[0.02, 10], [0.51, 11]] as const
const patrolFootPlants = [[0.41, 10], [0.91, 11]] as const
export type PoseBlend = {
  renderer: string
  clip: string
  elapsed: number
  duration: number
  speed: number
  loop: boolean
  age: number
}
const typeVariant = (type?: Weapon) => type === 'ice' || type === 'rocket'

type BodyHitZone = { anchor: number; radius: number; toward?: number }
const bodyHitZones = {
  head: { anchor: 1, radius: 1.02 },
  leftShoulder: { anchor: 2, radius: 1.28 },
  rightShoulder: { anchor: 3, radius: 1.28 },
  leftShin: { anchor: 8, radius: 1.28, toward: 10 },
  rightShin: { anchor: 9, radius: 1.28, toward: 11 }
} satisfies Record<string, BodyHitZone>
const bodyHitParts = Object.keys(bodyHitZones) as (keyof typeof bodyHitZones)[]
export type WeakPointPart = 'torso' | keyof typeof bodyHitZones | 'leftForearm' | 'rightForearm'
export const weakPointParts = ['torso', 'head', 'leftShoulder', 'rightShoulder',
  'leftForearm', 'rightForearm'] as const satisfies readonly WeakPointPart[]

export type HitPulseTint = 'damage' | 'ice' | 'volt' | 'rocket'
// Keep the existing snapshot tag for the shared red body flash.
export const redBodyPulse = 'rocket' satisfies HitPulseTint
export type WreckageSite = { at: Point; size: number }

export type WardenFrame = {
  position: Point; rotation: Quaternion; left?: Weapon; right?: Weapon
  clip: string; renderer: string; animation: number; elapsed: number; duration: number
  speed: number; loop: boolean; blend?: PoseBlend
}

export class WardenMotion {
  private elapsed = 0
  private speed = 0
  private loop = false
  private clip = 'Robot_' + idle
  private duration = motion[this.clip][0]
  protected renderer?: string
  private repeatReaction = false
  private renderLoadout = ''
  protected blend?: PoseBlend
  private L?: Weapon
  private R?: Weapon
  protected position: Point
  protected rotation = Quaternion.fromEulerDegrees(0, 180, 0)
  protected scale = 13.4
  private animation = 0
  private pivot?: {
    from: Quaternion; to: Quaternion; foot: Point; anchor: number; elapsed: number; duration: number
  }

  // The ranked simulation uses the same stone-level standing height as the authored boss.
  constructor(height = wardenStandingY, scale = 13.4) {
    this.position = point(center.x, height, center.z)
    this.scale = scale
  }

  hitPulse(_alpha: number, _tint: HitPulseTint = 'damage') {}
  loaded() { return true }

  frame(): WardenFrame {
    return { position: this.position, rotation: this.rotation, left: this.L, right: this.R,
      clip: this.clip, renderer: this.renderer ?? this.clip, animation: this.animation, elapsed: this.elapsed,
      duration: this.duration, speed: this.speed, loop: this.loop, blend: this.blend }
  }

  sync(frame: WardenFrame, dt: number) {
    const change = this.animation !== frame.animation || this.renderer !== frame.renderer
    const fade = 1 - Math.exp(-dt * 22)
    const snap = distanceXZ(this.position, frame.position) > 5
    this.position = Vector3.lerp(this.position, frame.position, snap ? 1 : fade)
    this.rotation = Quaternion.slerp(this.rotation, frame.rotation, snap ? 1 : fade)
    this.place()
    this.L = frame.left
    this.R = frame.right
    this.clip = frame.clip
    this.elapsed = frame.elapsed
    this.duration = frame.duration
    this.speed = frame.speed
    this.loop = frame.loop
    this.blend = frame.blend
    if (change) {
      const reset = this.renderer !== frame.renderer || frame.elapsed < 0.08
      this.setAnimation(frame.renderer, frame.speed, frame.loop, reset)
      this.animation = frame.animation
    }
    this.applyBlend()
  }

  receive(left: Weapon, right: Weapon) {
    this.L = left
    this.R = right
    return this.play('Armor_Receive', 1.18)
  }

  strip() {
    const variant = this.poseVariant()
    this.L = undefined
    this.R = undefined
    if (this.clip.startsWith('Robot_Armor_Break')) {
      this.blend = undefined
      this.renderLoadout = ''
      this.elapsed = this.duration
      this.speed = 0
      this.loop = false
      this.setAnimation('Robot_Reforged_Hold' + variant, 0, false)
    } else this.play(idle, 1, true)
  }

  get moving() { return this.loop }
  get basePosition() { return this.position }
  get finished() { return !this.loop && this.speed > 0 && this.elapsed >= this.duration }
  get playingAngry() { return this.clip.startsWith('Robot_Angry') && !this.finished }

  resetPosition() {
    this.position = point(center.x, this.position.y, center.z)
    this.rotation = Quaternion.fromEulerDegrees(0, 180, 0)
    this.place()
  }

  get pivoting() { return this.pivot !== undefined }

  headingError(target: Point) {
    const forward = Vector3.rotate(Vector3.Forward(), this.rotation)
    const yaw = Math.atan2(target.x - this.position.x, target.z - this.position.z)
    const diff = yaw - Math.atan2(forward.x, forward.z)
    return Math.atan2(Math.sin(diff), Math.cos(diff)) * 180 / Math.PI
  }

  startPivot(angle: number) {
    const right = angle > 0
    const anchor = right ? 11 : 10
    const foot = this.anchor(anchor)
    const from = this.rotation
    const rotation = Math.max(-113, Math.min(113, angle))
    const to = Quaternion.multiply(Quaternion.fromEulerDegrees(0, rotation, 0), from)
    const duration = this.play(right ? 'Pivot_Right' : 'Pivot_Left')
    this.pivot = { from, to, foot, anchor, elapsed: 0, duration }
  }

  face(target: Point, dt: number, speed = 5) {
    const diff = Vector3.subtract(target, this.position)
    if (Math.hypot(diff.x, diff.z) < 0.75) return true
    const yaw = Math.atan2(diff.x, diff.z) * 180 / Math.PI
    const goal = Quaternion.fromEulerDegrees(0, yaw, 0)
    const q = this.rotation
    const alignment = Math.abs(q.x * goal.x + q.y * goal.y + q.z * goal.z + q.w * goal.w)
    if (alignment >= 0.99993) return true
    this.rotation = Quaternion.slerp(q, goal, 1 - Math.exp(-dt * speed))
    this.place()
    return alignment >= 0.982
  }

  step(toward: Point, meters: number, limit = 19.7) {
    const distance = distanceXZ(this.position, toward)
    if (distance < 0.01 || meters <= 0) return false
    const next = withinArena(Vector3.lerp(this.position, point(toward.x, this.position.y, toward.z),
      Math.min(1, meters / distance)), limit)
    if (distanceXZ(this.position, next) < 0.001) return false
    this.position = next
    this.place()
    return true
  }

  protected place() {}

  protected poseVariant(l = this.L, r = this.R) {
    const left = typeVariant(l), right = typeVariant(r)
    return left && right ? '__IceMissile' : left ? '__L' : right ? '__R' : ''
  }

  protected blendWeight() {
    const t = clamp01((this.blend?.age ?? blendTime) / blendTime)
    return t * t * (3 - 2 * t)
  }

  protected setAnimation(clip: string, _speed: number, _loop: boolean, _reset = true) {
    this.renderer = clip
    this.animation++
  }

  play(action: string, rate = 1, loop = false, motionStyle = '', variant = this.poseVariant()) {
    const pivoting = action.startsWith('Pivot_')
    if (!pivoting) this.pivot = undefined
    const name = 'Robot_' + action
    const clip = name + motionStyle + variant
    // Loadout visibility and joint motion are keyed in the same clip on the shared skin.
    const loadout = this.L && this.R ? '__' + this.L + '_L__' + this.R + '_R' : ''
    let renderer = name
    if (action === 'Got_Hit') {
      // A new clip name lets Explorer replay the pose even if the last renderer state is still stopping.
      if (this.repeatReaction) renderer += '_Repeat'
      this.repeatReaction = !this.repeatReaction
    }
    renderer += loadout
    const locomotion = action === idle || action === 'Combat_Patrol' || action === 'Chase_Run' || action === 'Damaged_Run'
    if (locomotion && renderer === this.renderer) {
      const changed = rate !== this.speed || loop !== this.loop
      const keepLoop = loop || (rate === 0 && this.loop)
      this.speed = rate
      this.loop = loop
      if (changed) this.setAnimation(renderer, rate, keepLoop, false)
      return rate === 0 ? 0 : this.duration / rate
    }

    const wasLocomotion = /^Robot_(Idle|Combat_Patrol|Chase_Run|Damaged_Run|Pivot_)/.test(this.clip)
    this.blend = (locomotion || pivoting) && wasLocomotion && this.renderer && this.renderLoadout === loadout
      ? { renderer: this.renderer, clip: this.clip, elapsed: this.elapsed, duration: this.duration,
        speed: this.speed, loop: this.loop || this.speed === 0, age: 0 }
      : undefined
    this.clip = clip
    this.renderLoadout = loadout
    this.speed = rate
    this.loop = loop
    this.elapsed = 0
    this.duration = motion[clip][0]
    this.setAnimation(renderer, rate, loop)
    return rate === 0 ? 0 : this.duration / rate
  }

  freeze(seconds: number) {
    const clipSeconds = motion['Robot_Frozen' + this.poseVariant()][0]
    return this.play('Frozen', clipSeconds / seconds)
  }

  advance(dt: number) {
    const previous = this.elapsed
    const advanced = previous + dt * this.speed
    this.elapsed = advanced
    if (this.loop) this.elapsed %= this.duration
    const blend = this.blend
    if (blend) {
      blend.age += dt
      blend.elapsed += dt * blend.speed
      if (blend.loop) blend.elapsed %= blend.duration
      this.applyBlend()
      if (this.blendWeight() >= 1) this.blend = undefined
    }
    const turn = this.pivot
    if (!turn) {
      if (!this.loop || this.speed <= 0) return
      const plants = this.clip.startsWith('Robot_Combat_Patrol') ? patrolFootPlants
        : this.clip.startsWith('Robot_Chase_Run') || this.clip.startsWith('Robot_Damaged_Run') ? runFootPlants : undefined
      if (!plants) return
      for (const [fraction, anchor] of plants) {
        const contact = fraction * this.duration
        if (Math.floor((previous - contact) / this.duration) !== Math.floor((advanced - contact) / this.duration)) {
          return this.anchor(anchor)
        }
      }
      return
    }
    turn.elapsed += dt
    const phase = clamp01(turn.elapsed / turn.duration)
    const sweep = clamp01((phase - 0.19) / 0.66)
    this.rotation = Quaternion.slerp(turn.from, turn.to, sweep * sweep * (3 - 2 * sweep))
    // Counter the rig's rotation and blend around the supporting foot.
    const anchor = this.anchor(turn.anchor)
    this.position = withinArena(point(
      this.position.x + turn.foot.x - anchor.x, this.position.y, this.position.z + turn.foot.z - anchor.z
    ), 19.7)
    this.place()
    if (phase >= 1) this.pivot = undefined
  }

  protected applyBlend() {}

  private sample(clip: string, elapsed: number, duration: number, offset: number, size: number) {
    const [, samples] = motion[clip]
    const end = samples.length / trackWidth - 1
    const frame = clamp01(elapsed / duration) * end
    const from = Math.floor(frame), to = Math.min(end, from + 1)
    const u = frame - from
    return Array.from({ length: size }, (_, i) => {
      const a = samples[from * trackWidth + offset + i]
      return a + (samples[to * trackWidth + offset + i] - a) * u
    })
  }

  private renderedMotion(renderer: string | undefined, fallback: string) {
    // The body renderer uses the stance clips. The combat simulation also samples
    // clearance and firing-angle variants for aiming and collision.
    const clip = renderer?.replace(/__[a-z]+_L__[a-z]+_R$/, this.poseVariant()).replace('_Repeat', '')
    return clip && motion[clip] ? clip : fallback
  }

  private read(offset: number, size: number, secondsAhead = 0, rendered = false) {
    const elapsed = this.elapsed + secondsAhead * this.speed
    const clip = rendered ? this.renderedMotion(this.renderer, this.clip) : this.clip
    const pose = this.sample(clip, elapsed, rendered ? motion[clip][0] : this.duration, offset, size)
    const blend = this.blend
    if (!blend) return pose
    const previousClip = rendered ? this.renderedMotion(blend.renderer, blend.clip) : blend.clip
    const previous = this.sample(previousClip, blend.elapsed,
      rendered ? motion[previousClip][0] : blend.duration, offset, size)
    const weight = this.blendWeight()
    const flip = size === 7 && pose.slice(3).reduce((dot, value, i) => dot + value * previous[i + 3], 0) < 0
    return pose.map((value, i) => previous[i] * (1 - weight) + (flip && i >= 3 ? -value : value) * weight)
  }

  protected armorSocketTransform(side: Side) {
    const [x, y, z, qx, qy, qz, qw] = this.read(side === 'L' ? 0 : 7, 7, 0, true)
    return { position: point(x, y, z), rotation: Quaternion.normalize(Quaternion.create(qx, qy, qz, qw)) }
  }

  private world(p: Point) {
    return Vector3.add(this.position, Vector3.rotate(Vector3.scale(p, this.scale), this.rotation))
  }

  socket(side: Side, muzzle = false, type?: Weapon, secondsAhead = 0): Point {
    const [x, y, z, qx, qy, qz, qw] = this.read(side === 'L' ? 0 : 7, 7, secondsAhead)
    const weapon = type ?? (side === 'L' ? this.L : this.R)
    const anchor = point(x, y, z)
    if (!muzzle || !weapon) return this.world(anchor)
    const [mx, my, mz] = muzzleOffsets[weapon]
    const rotation = Quaternion.normalize(Quaternion.create(qx, qy, qz, qw))
    return this.world(Vector3.add(anchor, Vector3.rotate(point(-mx, my, mz), rotation)))
  }

  anchor(index: number) {
    const [x, y, z] = this.read(14 + index * 3, 3)
    return this.world(point(x, y, z))
  }

  get chest() {
    const t = this.anchor(0), h = this.anchor(1)
    return Vector3.lerp(t, h, 0.43)
  }

  wreckageSites(): WreckageSite[] {
    return [
      { at: this.anchor(0), size: 2.25 },
      { at: this.L ? this.armorHitVolume('L').center : this.anchor(4), size: 1.55 },
      { at: this.R ? this.armorHitVolume('R').center : this.anchor(5), size: 1.55 },
      { at: this.anchor(1), size: 0.95 },
      { at: this.bodyHitVolume(bodyHitZones.leftShin).center, size: 1.15 },
      { at: this.bodyHitVolume(bodyHitZones.rightShin).center, size: 1.15 }
    ]
  }

  armorHitVolume(side: Side) {
    return { center: Vector3.lerp(this.socket(side), this.socket(side, true), 0.55), radius: 1.55 }
  }

  weakPointHitVolume(part: WeakPointPart) {
    if (part === 'torso') return { center: this.chest, radius: 2.85 }
    if (part === 'leftForearm') return this.armorHitVolume('L')
    if (part === 'rightForearm') return this.armorHitVolume('R')

    return this.bodyHitVolume(bodyHitZones[part])
  }

  private bodyHitVolume(zone: BodyHitZone) {
    const anchor = this.anchor(zone.anchor)
    // Leg anchors sit at the joints. Follow the animated limb toward the center of the armor.
    const center = zone.toward === undefined ? anchor : Vector3.lerp(anchor, this.anchor(zone.toward), 0.32)
    return { center, radius: zone.radius }
  }

  hitVolumes() {
    const body = [
      this.weakPointHitVolume('torso'),
      ...bodyHitParts.map(part => this.weakPointHitVolume(part)),
      { center: this.anchor(4), radius: 1.16 },
      { center: this.anchor(5), radius: 1.16 },
      this.bodyHitVolume({ anchor: 6, radius: 1.14, toward: 8 }),
      this.bodyHitVolume({ anchor: 7, radius: 1.14, toward: 9 }),
      { center: this.anchor(10), radius: 0.88 },
      { center: this.anchor(11), radius: 0.88 }
    ]
    if (this.L) body.push(this.armorHitVolume('L'))
    if (this.R) body.push(this.armorHitVolume('R'))
    return body
  }

  pauseAttack() {
    const clip = this.renderer!
    const speed = this.speed
    this.speed = 0
    this.setAnimation(clip, 0, false, false)
    const paused = this.animation
    return () => {
      if (this.animation !== paused) return
      this.speed = speed
      this.setAnimation(clip, speed, false, false)
    }
  }

  attack(side: Side, type: Weapon, windup: number, target: Point) {
    const arm = side === 'L' ? 'Left' : 'Right'
    const braced = type === 'flame'
    const action = (braced ? 'Firebust_' + arm : arm + '_Attack')
    const distance = distanceXZ(this.position, target) * 13.4 / this.scale
    const tier = aimDistances.reduce((best, probe) =>
      Math.abs(probe - distance) < Math.abs(best - distance) ? probe : best)
    const aimed = action + '_Aim' + tier
    const armed = this.L !== undefined && this.R !== undefined
    const style = armed ? (braced ? '_Brace' : '_Heavy') : ''
    // Muzzle samples must use the same clearance variant as the borrowed skeletal tracks.
    const animationWeapon = braced ? 'flame' : 'rocket'
    const variant = armed
      ? this.poseVariant(side === 'L' ? animationWeapon : this.L, side === 'R' ? animationWeapon : this.R)
      : this.poseVariant()
    const [duration] = motion['Robot_' + aimed + style + variant]
    const release = braced ? bracedRelease : heavyRelease
    return this.play(aimed, duration * release / windup, false, style, variant)
  }

}
