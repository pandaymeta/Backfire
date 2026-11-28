import {
  AudioSource, AvatarAnchorPointType, AvatarAttach, Billboard, BillboardMode, ColliderLayer, engine, Entity, GltfContainer,
  GltfNodeModifiers, Material, MaterialTransparencyMode, MeshRenderer, TextAlignMode, TextShape, Transform, VisibilityComponent
} from '@dcl/sdk/ecs'
import { Color3, Color4, Quaternion, Vector3 } from '@dcl/sdk/math'
import { center as arenaCenter, clamp01, distanceXZ, ground, playerHeartCount, point, Point, Shape, Side, wardenHeartCount, type Weapon } from './rules'

import { audioCueUrl, isAttackWarning } from './audio'
import { VoltFX } from './volt'
import { FlameFX } from './flame'
import { CryoFX, CryoFlight, CryoImpact } from './cryo'
import type { WardenMotion } from './wardenMotion'
import { MissileFlight, missilePoint, salvoContact } from './rockets'

type FlyingMissile = { id: number; entity: Entity; flight: MissileFlight; scale: number; age: number; nextPuff: number; cast?: number }
type Tint = readonly number[]
const heartArt = ['health-heart-empty', 'health-heart-half', 'health-heart-full'] as const
const groundWarningArt = {
  disk: 'disk', ring: 'ring', cone: 'cone', line: 'rectangle'
} as const satisfies Record<Shape['kind'], string>
type GroundWarningArt = (typeof groundWarningArt)[Shape['kind']]
type Art = GroundWarningArt | (typeof heartArt)[number] | 'glow' | 'coin' | 'missile-smoke' | 'missile-fire' | 'missile-blast'
type Sprite = {
  entity: Entity; art?: Art; tint: string; billboard: boolean; visible: boolean
}
type HeartSprite = Sprite & {
  fill?: number
  lossFill?: number
  blinkAt?: number
}
type Burst = {
  sprite: Sprite; art?: Art; start: Point; end: Point; life: number; age: number
  size: number; tint: Tint; spread: number; fadeDuration?: number; cast?: number; boostDust?: boolean
}

const assets = 'assets/Backfire/'
const fxImagePath = (art: Art) => assets + 'Fx/' + art + '.png'
export const healthHeartImages = heartArt.map(fxImagePath)
export const groundWarningImages = Object.values(groundWarningArt).map(fxImagePath)
const spriteOpacity = (alpha: number) => Math.round(clamp01(alpha) * 24) / 24
const maxParticles = 72
const up = Vector3.Up()
const noseForward = Quaternion.fromEulerDegrees(90, 0, 0)
const flat = Quaternion.fromEulerDegrees(90, 0, 0)
const blastSmokeTint = [0.48, 0.50, 0.55] as const
const footstepDustTint = [1, 0.78, 0.50] as const
const trailSmokeLife = 0.49
const trailSmokeGrowth = 1.35
const voltSmokeTint = [0.65, 0.72, 1] as const
const wreckageSeconds = 7
const wreckageIntervals = { flame: 0.27, ice: 0.31, tesla: 0.48, rocket: 0.22 } as const
// Screen-facing offsets and widths for the outer smoke puffs and the center cloud.
const smokeLobes = [
  [-0.27, 0.19, 0.30], [0.01, 0.30, 0.23], [0.28, 0.12, 0.34],
  [0.09, -0.24, 0.33], [-0.26, -0.14, 0.28], [-0.02, 0.0, 0.37]
] as const
const heartTint = [1, 1, 1] as const
const heartBlinkStep = { boss: 0.08, player: 0.12 } as const

export class FX {
  private readonly volt = new VoltFX((from, to, size, life, cast) => {
    this.puff('missile-smoke', from, to, size, life, 0.86, cast, voltSmokeTint, life * 0.75)
  })
  private readonly flame = new FlameFX((from, to, size, life, cast) => {
    this.puff('missile-smoke', from, to, size, life, 0.83, cast, blastSmokeTint, life * 0.80)
  })
  private readonly cryo: CryoFX
  private playerHitAnchor?: Entity
  private wreckage?: { weapon: Weapon; age: number; nextPuff: number; puffIndex: number }
  private missiles: FlyingMissile[] = []
  private spareMissiles = [this.createMissile()]
  private particles: Burst[] = []
  private spare: Sprite[] = []
  private readonly spareWarnings: Record<Shape['kind'], FieldSprite[]> = { disk: [], ring: [], cone: [], line: [] }
  private readonly warningMarks = new Map<Entity, Entity>()
  private sounds: Entity[] = []
  private soundCasts: (number | undefined)[] = []
  private audioIndex = 0
  private readonly playerHearts: HeartSprite[] = Array.from({ length: playerHeartCount }, () => this.sprite())
  private readonly bossHearts: HeartSprite[] = Array.from({ length: wardenHeartCount }, () => this.sprite())

  constructor(private readonly onSound: (name: string) => void, private readonly imageReady: (path: string) => boolean) {
    this.cryo = new CryoFX((at, cast) => this.sound('ice-break', at, 0.6, false, cast), imageReady)
    // Bind each texture before its first visible frame. All puffs still share the capped pool.
    const warm = (art: Art, count: number) => {
      for (let i = 0; i < count; i++) {
        const sprite = this.sprite()
        this.put(sprite, art, heartTint, 1, Vector3.Zero(), 0, 0, undefined, true)
        this.recycle(sprite)
      }
    }
    warm('missile-blast', 3)
    warm('missile-fire', 14)
    // Warm the common trail and blast sprites. Extra puffs use the same capped pool.
    warm('missile-smoke', 33)
    // Prepare one cone, one lane, and all three rocket-volley circles while hidden.
    for (const kind of ['cone', 'line', 'disk', 'disk', 'disk'] as const) {
      const sprite = this.createWarning(kind)
      this.put(sprite, groundWarningArt[kind], heartTint, 1, Vector3.Zero(), 0, 0, flat)
      this.recycleWarning(sprite)
    }
  }

  get heartLossAnimating() {
    return this.playerHearts.some(heart => heart.lossFill !== undefined) ||
      this.bossHearts.some(heart => heart.lossFill !== undefined)
  }

  heartBar(owner: 'boss' | 'player', halves: number, at: Point, camera: Point, size: number, now: number,
    { visible = true, viewRotation, hitWithoutFillLoss = false }:
      { visible?: boolean; viewRotation?: Quaternion; hitWithoutFillLoss?: boolean } = {}) {
    const sprites = owner === 'boss' ? this.bossHearts : this.playerHearts
    const rotation = viewRotation ?? Quaternion.lookRotation(Vector3.subtract(at, camera))
    const right = Vector3.rotate(Vector3.Right(), rotation)
    const activeHeart = Math.ceil(halves / 2) - 1
    const blinkStep = heartBlinkStep[owner]
    for (const [i, sprite] of sprites.entries()) {
      const fill = Math.min(2, Math.max(0, halves - i * 2))
      if (sprite.blinkAt !== undefined && now - sprite.blinkAt >= 4 * blinkStep) {
        sprite.blinkAt = undefined
        sprite.lossFill = undefined
      }
      if (sprite.fill !== undefined) {
        if (fill < sprite.fill && sprite.lossFill === undefined) {
          // Further damage updates the target fill while this blink runs to its original end.
          sprite.lossFill = sprite.fill
          sprite.blinkAt = now
        } else if (fill > sprite.fill) {
          sprite.lossFill = undefined
          sprite.blinkAt = undefined
        } else if (hitWithoutFillLoss && i === activeHeart) {
          sprite.blinkAt ??= now
        }
      }
      sprite.fill = fill
      const displayedFill = sprite.lossFill ?? fill
      if (!visible || !this.imageReady(healthHeartImages[displayedFill])) {
        this.hide(sprite)
        continue
      }
      const dimmed = sprite.blinkAt !== undefined && Math.floor((now - sprite.blinkAt) / blinkStep) % 2 === 0
      const offset = (i - (sprites.length - 1) / 2) * size * 0.98
      const position = Vector3.add(at, Vector3.scale(right, offset))
      this.put(sprite, heartArt[displayedFill], heartTint, dimmed ? 0.25 : 1, position, size, size, rotation)
    }
  }

  sprite(): Sprite {
    const entity = engine.addEntity()
    Transform.create(entity)
    MeshRenderer.setPlane(entity)
    VisibilityComponent.create(entity, { visible: false })
    return { entity, tint: '', billboard: false, visible: false }
  }

  hide(s: Sprite) {
    if (s.visible) VisibilityComponent.getMutable(s.entity).visible = false
    s.visible = false
  }

  put(s: Sprite, art: Art | undefined, tint: Tint, alpha: number, position: Point,
    width: number, height: number, rotation?: Quaternion, billboard = false) {
    const tr = Transform.getMutable(s.entity)
    tr.position = position
    tr.scale = Vector3.create(width, height, 1)
    if (rotation) tr.rotation = rotation
    if (billboard !== s.billboard) {
      if (billboard) Billboard.createOrReplace(s.entity, { billboardMode: BillboardMode.BM_ALL })
      else Billboard.deleteFrom(s.entity)
      s.billboard = billboard
    }

    const opacity = spriteOpacity(alpha)
    const colorKey = tint.join() + '/' + opacity
    if (s.art !== art || s.tint !== colorKey) {
      const color = Color4.create(tint[0], tint[1], tint[2], opacity)
      if (art || opacity < 1) {
        const texture = art ? Material.Texture.Common({ src: fxImagePath(art) }) : undefined
        Material.setPbrMaterial(s.entity, {
          texture,
          albedoColor: color,
          emissiveColor: Color3.create(tint[0], tint[1], tint[2]),
          emissiveTexture: texture,
          emissiveIntensity: 0.36,
          metallic: 0,
          roughness: 1,
          specularIntensity: 0,
          castShadows: false,
          transparencyMode: MaterialTransparencyMode.MTM_ALPHA_BLEND
        })
      } else Material.setBasicMaterial(s.entity, { diffuseColor: color, castShadows: false })
      s.art = art
      s.tint = colorKey
    }
    if (!s.visible) VisibilityComponent.getMutable(s.entity).visible = true
    s.visible = true
  }

  line(s: Sprite, a: Point, b: Point, width: number, tint: Tint, alpha: number, camera: Point, art?: Art) {
    const middle = Vector3.lerp(a, b, 0.5)
    const direction = Vector3.normalize(Vector3.subtract(b, a))
    const view = Vector3.normalize(Vector3.subtract(camera, middle))
    const normal = Vector3.cross(direction, Vector3.cross(view, direction))
    const rotation = Quaternion.lookRotation(normal, direction)
    this.put(s, art, tint, alpha, middle, width, Vector3.distance(a, b), rotation)
  }

  private createWarning(kind: Shape['kind']): FieldSprite {
    const sprite = { ...this.sprite(), kind }
    const mark = engine.addEntity()
    Transform.create(mark, { rotation: flat })
    TextShape.create(mark, {
      text: '<b>X</b>', fontSize: 10, width: 2, height: 2,
      textAlign: TextAlignMode.TAM_MIDDLE_CENTER
    })
    VisibilityComponent.create(mark, { visible: false })
    this.warningMarks.set(sprite.entity, mark)
    return sprite
  }

  acquireWarning(shape: Shape): FieldSprite {
    // Keep the warning texture and its glyph together in the pool.
    return this.spareWarnings[shape.kind].pop() ?? this.createWarning(shape.kind)
  }

  private hideWarning(sprite: FieldSprite) {
    this.hide(sprite)
    const mark = this.warningMarks.get(sprite.entity)!
    if (VisibilityComponent.get(mark).visible) VisibilityComponent.getMutable(mark).visible = false
  }

  recycleWarning(sprite: FieldSprite) {
    this.hideWarning(sprite)
    this.spareWarnings[sprite.kind].push(sprite)
  }

  private drawWarningMark(sprite: FieldSprite, at: Point, size: number, tint: Tint, alpha: number) {
    const mark = this.warningMarks.get(sprite.entity)!
    const position = point(at.x, at.y + 0.025, at.z)
    const transform = Transform.get(mark)
    if (Vector3.distanceSquared(transform.position, position) > 0.000001 || transform.scale.x !== size) {
      const mutable = Transform.getMutable(mark)
      mutable.position = position
      mutable.scale = Vector3.create(size, size, size)
    }

    // Keep the glyph close to the red edge and distinct from the fill.
    const color = Color4.create(
      tint[0] * 0.96, tint[1] + (1 - tint[1]) * 0.16, tint[2], spriteOpacity(alpha) * 0.90
    )
    const previous = TextShape.get(mark).textColor
    if (previous?.r !== color.r || previous.g !== color.g || previous.b !== color.b || previous.a !== color.a) {
      TextShape.getMutable(mark).textColor = color
    }
    if (!VisibilityComponent.get(mark).visible) VisibilityComponent.getMutable(mark).visible = true
  }

  ground(sprite: FieldSprite, shape: Shape, tint: Tint, alpha: number) {
    const art = groundWarningArt[shape.kind]
    // Lift the low end of the warning pulse while retaining the texture's soft edges.
    const opacity = Math.cbrt(clamp01(alpha))
    if (!this.imageReady(fxImagePath(art))) {
      this.hideWarning(sprite)
      return
    }
    if (shape.kind === 'disk' || shape.kind === 'ring') {
      const diameter = shape.radius * 2
      this.put(sprite, art, tint, opacity, shape.at, diameter, diameter, flat)
      if (shape.kind === 'disk') {
        this.drawWarningMark(sprite, shape.at, diameter * 0.61, tint, opacity)
      } else {
        // Mark the dangerous band. The center of a ring is safe.
        const heading = Math.atan2(arenaCenter.z - shape.at.z, arenaCenter.x - shape.at.x)
        const distance = (shape.radius + shape.inner) / 2
        const at = point(shape.at.x + Math.cos(heading) * distance, shape.at.y, shape.at.z + Math.sin(heading) * distance)
        this.drawWarningMark(sprite, at, shape.radius - shape.inner, tint, opacity)
      }
      return
    }

    const delta = Vector3.subtract(shape.end, shape.at)
    const length = Vector3.length(delta)
    const midpoint = Vector3.lerp(shape.at, shape.end, 0.5)
    this.put(sprite, art, tint, opacity, midpoint, shape.width, length, Quaternion.lookRotation(up, delta))
    const at = shape.kind === 'cone' ? Vector3.lerp(shape.at, shape.end, 0.65) : midpoint
    const span = shape.kind === 'cone' ? shape.width * 0.65 : shape.width
    this.drawWarningMark(sprite, at, Math.min(span, length) * 0.86, tint, opacity)
  }

  beam(a: Point, b: Point, tint: Tint, width: number, duration: number, camera: Point, cast?: number) {
    const sprite = this.acquire()
    this.line(sprite, a, b, width, tint, 0.88, camera)
    this.particles.push({ sprite, start: a, end: b, tint, size: width, age: 0, life: duration, spread: -1, cast })
  }

  particle(a: Point, b: Point, tint: Tint, size: number, life: number, spread = 0, cast?: number) {
    const sprite = this.acquire()
    this.particles.push({ sprite, start: a, end: b, tint, size, age: 0, life, spread, cast })
    this.put(sprite, 'glow', tint, 0.90, a, size, size, undefined, true)
  }

  sparks(at: Point, tint: Tint, count: number, size: number, spread: number, life = 0.3, cast?: number) {
    for (let i = 0; i < count; i++) {
      const angle = i * 2.39996
      const delta = spread * (0.35 + i / count)
      this.particle(at, point(at.x + Math.cos(angle) * delta, at.y + delta * (0.4 + i % 3 * 0.2),
        at.z + Math.sin(angle) * delta), tint, size, life + i % 3 * 0.08, 0.5, cast)
    }
  }

  private createMissile() {
    const entity = engine.addEntity()
    Transform.create(entity)
    VisibilityComponent.create(entity, { visible: false })
    GltfContainer.create(entity, { src: assets + 'Fx/shotgun-missile.glb',
      visibleMeshesCollisionMask: ColliderLayer.CL_NONE, invisibleMeshesCollisionMask: ColliderLayer.CL_NONE })
    GltfNodeModifiers.create(entity, { modifiers: [{ path: '', castShadows: false }] })
    return entity
  }

  voltStrike(from: Point, to: Point, ultimate: boolean, cast?: number) {
    this.volt.strike(from, to, ultimate, cast)
  }

  flameJet(from: Point, to: Point, ultimate: boolean, hold: number, cast?: number, length?: number) {
    this.flame.sample(from, to, ultimate, hold, cast, length)
  }

  igniteWarden(duration: number) {
    this.flame.ignite(duration)
  }

  playerHit(weapon: 'flame' | 'tesla', duration?: number) {
    if (this.playerHitAnchor === undefined) {
      this.playerHitAnchor = engine.addEntity()
      Transform.create(this.playerHitAnchor)
      AvatarAttach.create(this.playerHitAnchor, { anchorPointId: AvatarAnchorPointType.AAPT_SPINE2 })
    }
    if (weapon === 'flame') this.flame.ignitePlayer(this.playerHitAnchor, duration)
    else this.volt.shockPlayer(this.playerHitAnchor, duration)
  }

  setPlayerFreeze(remaining: number, avatar: Point, duration?: number) {
    this.cryo.setPlayerFreeze(remaining, avatar, duration)
  }

  playerLanding(at: Point, forward: Point, heavy: boolean) {
    const side = point(forward.z, 0, -forward.x)
    for (const offset of [-1, 0, 1]) {
      const start = Vector3.add(at, Vector3.scale(side, 0.2 * offset))
      const drift = Vector3.add(start, point(side.x * offset * 0.65, 0.36, side.z * offset * 0.65))
      this.puff('missile-smoke', start, drift, heavy ? 0.94 : 0.72, 0.55, 0.64, undefined, footstepDustTint, 0.34)
    }
    this.sound('player-land', at, heavy ? 0.66 : 0.52, true, undefined, heavy ? 0.94 : 1.03)
  }

  cryoLaunch(id: number, flight: CryoFlight, ultimate: boolean, cast?: number) {
    this.cryo.launch(id, flight, ultimate, cast)
  }

  cryoImpact(id: number, at: Point, mode: CryoImpact, cast?: number, impactPoint?: Point, areaRadius?: number) {
    this.cryo.impact(id, at, mode, cast ?? undefined, impactPoint, areaRadius)
  }

  missileLaunch(id: number, flight: MissileFlight, cast?: number) {
    const entity = this.spareMissiles.pop() ?? this.createMissile()
    const playerScale = flight.lane !== undefined && flight.trajectory !== 'arc' ? 2.55 : 2.10
    const scale = cast === undefined ? playerScale : 2.45
    const tr = Transform.getMutable(entity)
    tr.position = flight.from
    tr.scale = Vector3.create(scale, scale, scale)
    const missile = { id, entity, flight, cast, scale, age: 0, nextPuff: 0 }
    this.missiles.push(missile)
    this.moveMissile(missile, 0)
    VisibilityComponent.getMutable(entity).visible = true
  }

  private moveMissile(missile: FlyingMissile, dt: number, rig?: Pick<WardenMotion, 'weakPointHitVolume'>) {
    const { flight, entity, scale, cast } = missile
    missile.age += dt
    const t = clamp01(missile.age / flight.duration)
    const target = rig && flight.targetPart ? salvoContact(rig, flight.targetPart, flight.from) : flight.to
    const center = missilePoint(flight, t, target)
    const heading = (p: number) => Vector3.normalize(Vector3.subtract(
      missilePoint(flight, Math.min(1, p + 0.012), target), missilePoint(flight, Math.max(0, p - 0.012), target)))
    const direction = heading(t)
    const tr = Transform.getMutable(entity)
    tr.position = center
    tr.rotation = Quaternion.multiply(Quaternion.lookRotation(direction, Math.abs(direction.y) > 0.97 ? Vector3.Right() : up), noseForward)
    // Sample the nozzle in world space so a low frame rate doesn't leave gaps in the plume.
    const until = Math.min(missile.age, flight.duration)
    missile.nextPuff = Math.max(missile.nextPuff, until - 0.18)
    while (missile.nextPuff <= until) {
      const p = missile.nextPuff / flight.duration
      const axis = heading(p)
      const nozzle = Vector3.add(missilePoint(flight, p, target), Vector3.scale(axis, -0.65 * scale))
      const behind = Vector3.add(nozzle, Vector3.scale(axis, -0.6 * scale))
      const curl = Math.sin(missile.nextPuff * 27 + missile.id)
      this.puff('missile-fire', nozzle, behind, scale * 0.59, 0.18, -0.42, cast)
      this.puff('missile-smoke', behind, point(behind.x + 0.20 * curl, behind.y + 0.62, behind.z - 0.15 * curl),
        scale * (0.64 + 0.075 * curl), trailSmokeLife, trailSmokeGrowth, cast)
      missile.nextPuff += 0.06
    }
  }

  private recycleMissile(index: number) {
    const [m] = this.missiles.splice(index, 1)
    VisibilityComponent.getMutable(m.entity).visible = false
    this.spareMissiles.push(m.entity)
  }

  missileImpact(id: number, at: Point, ultimate: boolean, cast?: number, lane?: number, impactRadius = 0, salvo = ultimate, bodyImpact = false) {
    const index = this.missiles.findIndex(m => m.id === id)
    const impactLane = lane ?? this.missiles[index]?.flight.lane
    if (index >= 0) this.recycleMissile(index)
    // Older ranked servers emit a single shared blast for the full volley.
    if (!bodyImpact && ultimate && impactLane != null && impactLane !== -1) return

    const diameter = bodyImpact ? 5.6 : Math.max(8.6 * (ultimate ? 1.65 : 1), impactRadius * 2)
    const base = bodyImpact ? at : point(at.x, Math.max(at.y + 0.25, arenaCenter.y + diameter * 0.22), at.z)
    const crown = bodyImpact ? point(at.x, at.y + 0.48, at.z)
      : point(at.x, Math.max(at.y + 1.0, arenaCenter.y + diameter * 0.46), at.z)
    const camera = Transform.getOrNull(engine.CameraEntity)?.position
    const view = camera ? Vector3.normalize(Vector3.subtract(camera, crown)) : point(0, 0, -1)
    const front = Vector3.scale(view, bodyImpact ? 0.45 : ultimate ? 6.2 : 3.1)
    const center = Vector3.add(crown, front)
    const flashLife = 0.48
    const flashStart = Vector3.add(base, front)

    // Keep smoke on a plane behind the flash while the two expand together.
    const smokeDepth = Vector3.scale(view, -diameter * 0.11)
    const smokeBase = Vector3.add(flashStart, smokeDepth)
    const smokeCrown = Vector3.add(center, smokeDepth)
    const right = Math.abs(view.y) < 0.99 ? Vector3.normalize(Vector3.cross(view, up)) : Vector3.Right()
    const screenUp = Vector3.normalize(Vector3.cross(right, view))
    for (const [i, [x, y, width]] of smokeLobes.entries()) {
      const side = Vector3.scale(right, x * diameter)
      const start = Vector3.add(smokeBase,
        Vector3.add(Vector3.scale(side, 0.57), Vector3.scale(screenUp, y * diameter * 0.57)))
      // The outer puffs fan sideways as the whole cloud lifts behind the flash.
      const rise = diameter * (y * 1.35 + 0.34 + i % 3 * 0.04)
      const end = Vector3.add(smokeCrown, Vector3.add(Vector3.scale(side, 1.42), Vector3.scale(screenUp, rise)))
      const life = 1.60 + (i % 3) * 0.12
      this.puff('missile-smoke', start, end, diameter * width * 0.83, life, 0.94,
        cast, blastSmokeTint, life - 0.14)
    }
    // The three-puff flash peaks at 63% of the effect diameter, inside the smoke cloud.
    this.puff('missile-blast', flashStart, center, diameter * 0.184, flashLife, 2.45, cast)
    if (!salvo) this.sound('burst', at, 0.46, false, cast)
  }

  footstepDust(at: Point, forward: Point, side: number, boostedRun: boolean) {
    const drift = point(at.x - forward.x * 0.21 + forward.z * side * 0.14, at.y + 0.42,
      at.z - forward.z * 0.21 - forward.x * side * 0.14)
    const dust = this.puff('missile-smoke', at, drift, 0.69, 0.74, 0.9, undefined, footstepDustTint, 0.55)
    dust.boostDust = boostedRun
  }

  clearBoostDust() {
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const particle = this.particles[i]
      if (!particle.boostDust) continue
      this.recycle(particle.sprite)
      this.particles.splice(i, 1)
    }
  }

  updateWreckage(dt: number, weapon: Weapon | undefined, rig: WardenMotion, camera: Point) {
    if (this.wreckage && this.wreckage.weapon !== weapon) this.clearWreckage()
    if (weapon === undefined) return

    if (!this.wreckage) {
      const { clip, elapsed, duration } = rig.frame()
      // Both collapse clips have grounded the major pieces by this point.
      if (!clip.startsWith('Robot_Death') || elapsed < duration * 0.52) return
      this.wreckage = { weapon, age: 0, nextPuff: 0, puffIndex: 0 }
    }
    const wreckage = this.wreckage
    if (wreckage.age >= wreckageSeconds) return
    const age = wreckage.age
    wreckage.age += dt
    if (wreckage.age >= wreckageSeconds) {
      this.hideWreckage()
      return
    }

    const sites = rig.wreckageSites()
    const strength = Math.min(0.28 + age / 0.38, 1, (wreckageSeconds - age) / 1.2)
    if (weapon === 'flame') this.flame.drawWreckage(sites, camera, age, strength)
    else if (weapon === 'ice') this.cryo.drawWreckage(sites, strength)
    else if (weapon === 'tesla') this.volt.drawWreckage(sites, age, strength)

    if (age < wreckage.nextPuff || age >= wreckageSeconds - 1.5) return
    const index = wreckage.puffIndex++
    wreckage.nextPuff = age + wreckageIntervals[weapon]
    const { at, size } = sites[index % sites.length]
    const angle = index * 2.4
    const from = Vector3.add(at, point(0, size * 0.18, 0))
    const rocket = weapon === 'rocket'
    const ice = weapon === 'ice'
    const rise = rocket ? 2.2 : ice ? 0.65 : 1.6
    const drift = Vector3.add(from, point(Math.cos(angle) * 0.92, rise * size, Math.sin(angle) * 0.92))
    const tint = rocket ? [0.37, 0.33, 0.31] : ice ? [0.64, 0.87, 1] : weapon === 'tesla' ? voltSmokeTint : blastSmokeTint
    const life = rocket ? 2.0 : 1.2
    this.puff('missile-smoke', from, drift, size * (rocket ? 0.92 : 0.65), life, 1.05, undefined, tint, life * 0.82)
    if (rocket) {
      this.sparks(from, [1, 0.47, 0.15], index < sites.length ? 5 : 2, 0.49, size * 1.25, 0.40)
      if (index < sites.length) this.puff('missile-fire', from, Vector3.add(from, point(0, size * 0.6, 0)),
        size * 0.72, 0.34, 0.35)
    }
  }

  private hideWreckage() {
    this.flame.hideWreckage()
    this.cryo.hideWreckage()
    this.volt.hideWreckage()
  }

  private clearWreckage() {
    this.hideWreckage()
    this.wreckage = undefined
  }

  private puff(art: 'missile-fire' | 'missile-smoke' | 'missile-blast', start: Point, end: Point, size: number, life: number, spread: number, cast?: number, tint: Tint = heartTint, fadeDuration?: number) {
    const sprite = this.acquire(art)
    const particle: Burst = { sprite, art, start, end, size, life, spread, tint, age: 0, fadeDuration, cast }
    this.particles.push(particle)
    this.put(sprite, art, tint, 1, start, size, size, undefined, true)
    return particle
  }

  update(dt: number, camera: Point, rig?: Pick<WardenMotion, 'chest' | 'frame' | 'socket' | 'hitVolumes' | 'weakPointHitVolume'>, playerMuzzle?: (at: Point) => Point, voltHitPulse = 0, voltArm?: Side) {
    this.volt.update(dt, camera, rig, playerMuzzle, voltHitPulse, voltArm)
    this.flame.update(dt, camera, rig, playerMuzzle)
    this.cryo.update(dt, camera, rig, playerMuzzle)
    for (let i = this.missiles.length - 1; i >= 0; i--) {
      const m = this.missiles[i]
      this.moveMissile(m, dt, rig)
      if (m.age > m.flight.duration + 0.18) this.recycleMissile(i)
    }
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i]
      p.age += dt
      if (p.age >= p.life) {
        this.recycle(p.sprite)
        this.particles.splice(i, 1)
        continue
      }
      const t = p.age / p.life
      if (p.spread === -1) this.line(p.sprite, p.start, p.end, p.size, p.tint, 0.95 * (1 - t), camera)
      else {
        const expansion = p.art === 'missile-blast' ? 1 - (1 - t) ** 4 : t
        const size = p.size * (1 + expansion * p.spread)
        const alpha = p.art ? clamp01((p.life - p.age) / (p.fadeDuration ?? p.life * 0.4)) : 0.95 * (1 - t)
        this.put(p.sprite, p.art ?? 'glow', p.tint, alpha, Vector3.lerp(p.start, p.end, expansion), size, size, undefined, true)
      }
    }
  }

  private acquire(art?: Art) {
    const match = this.spare.findIndex(s => s.art === art)
    if (match >= 0) return this.spare.splice(match, 1)[0]
    if (this.spare.length + this.particles.length < maxParticles) return this.sprite()
    if (!this.spare.length) this.recycle(this.particles.shift()!.sprite)
    return this.spare.pop()!
  }

  private recycle(s: Sprite) {
    this.hide(s)
    this.spare.push(s)
  }

  stopCast(cast: number) {
    this.volt.clear(cast)
    this.flame.clear(cast)
    this.cryo.clear(cast)
    for (let i = this.missiles.length - 1; i >= 0; i--) if (this.missiles[i].cast === cast) this.recycleMissile(i)
    for (let i = this.particles.length - 1; i >= 0; i--) {
      if (this.particles[i].cast !== cast) continue
      const [particle] = this.particles.splice(i, 1)
      this.recycle(particle.sprite)
    }
    this.sounds.forEach((sound, index) => {
      if (this.soundCasts[index] === cast) AudioSource.stopSound(sound)
    })
  }

  clear() {
    this.clearWreckage()
    this.volt.clear()
    this.flame.clear()
    this.cryo.clear()
    while (this.missiles.length) this.recycleMissile(this.missiles.length - 1)
    for (const p of this.particles) this.recycle(p.sprite)
    this.particles.length = 0
    this.sounds.forEach(sound => AudioSource.stopSound(sound))
  }

  sound(name: string, at: Point, volume = 0.42, global = false, cast?: number, pitch?: number) {
    const warning = isAttackWarning(name)
    // Give each salvo launch its own source so the next shot can never restart it.
    const playerShot = global && cast === undefined && name.startsWith('fire-') && name !== 'fire-rocket-ultimate'
    const confirmedHit = global && name.startsWith('impact-')
    // Reserve separate sources for the warning, the player's launch, and each side's hit confirmation.
    const impactSlot = cast === undefined ? 9 : 8
    // Salvo landings can overlap and must reach different sources.
    const index = warning ? 11 : playerShot ? 10 : confirmedHit && name !== 'impact-rocket-ultimate' ? impactSlot : this.audioIndex++ % 8
    const entity = this.sounds[index] ?? engine.addEntity()
    this.sounds[index] = entity
    this.soundCasts[index] = confirmedHit ? undefined : cast
    Transform.createOrReplace(entity, { position: at })
    const url = audioCueUrl(name)
    const playbackPitch = pitch ?? (global || warning ? 1 : 0.96 + Math.random() * 0.08)
    const source = AudioSource.getMutableOrNull(entity)
    if (source) {
      source.global = global || warning
      source.volume = volume
      source.pitch = playbackPitch
      AudioSource.playSound(entity, url)
    } else AudioSource.create(entity, {
      audioClipUrl: url, global: global || warning, volume, pitch: playbackPitch, loop: false, playing: true
    })
    this.onSound?.(name)
  }
}

export type FieldSprite = Sprite & { readonly kind: Shape['kind'] }

