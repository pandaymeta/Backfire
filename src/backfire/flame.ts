import { Billboard, BillboardMode, engine, Entity, Material, MaterialTransparencyMode, MeshRenderer, Transform, VisibilityComponent } from '@dcl/sdk/ecs'
import { Color3, Color4, Quaternion, Vector3 } from '@dcl/sdk/math'
import { clamp01, point, Point } from './rules'
import type { WardenMotion, WreckageSite } from './wardenMotion'

type Rig = Pick<WardenMotion, 'chest' | 'socket'>
type FlameSprite = { entity: Entity; frames: number[][]; frame: number }
type SmokeEmitter = (from: Point, to: Point, size: number, life: number, cast?: number) => void
type Jet = {
  radial?: Point; smokeFrame: number; from: Point; to: Point; length: number
  age: number; remaining: number; ultimate: boolean; cast?: number
}

function flameFrame(column: number, row: number, width: number, height: number) {
  const left = (column * width + 0.5) / 512, right = left + (width - 1) / 512
  const top = 1 - (row * height + 0.5) / 512, bottom = top - (height - 1) / 512
  return [left, bottom, right, bottom, right, top, left, top, left, top, right, top, right, bottom, left, bottom]
}

const flameTexture = Material.Texture.Common({ src: 'assets/Backfire/Fx/flameburst.png' })
const jetFrameCount = 8
const jetFrameWidth = 256
const jetFrameHeight = 96
const jetFrameAspect = jetFrameHeight / jetFrameWidth
const jetFrames = Array.from({ length: jetFrameCount }, (_, i) =>
  flameFrame(i % 2, Math.floor(i / 2), jetFrameWidth, jetFrameHeight))
const burnFrames = Array.from({ length: 4 }, (_, i) => flameFrame(i, 3, 128, 128))
const jetOpacity = 0.75

// Three faces around the shot axis. Each starts at the same muzzle and opens toward the impact.
const rimAngles = [[1, 0], [-0.5, Math.sqrt(3) / 2], [-0.5, -Math.sqrt(3) / 2]] as const
const white = Color3.create(1, 1, 1)
const jetSmokeOffsets = [0.38, 0.73, 0.51, 0.86, 0.62] as const
const playerBurnSeconds = 1.35
const playerFlameOffsets = [point(-0.26, -0.16, 0.17), point(0.26, -0.19, 0.12), point(0.05, -0.53, -0.09)]

export class FlameFX {
  private jet?: Jet
  private readonly stream = rimAngles.map(() => this.sprite(jetFrames, 0, jetOpacity))
  private readonly burning = Array.from({ length: 3 }, (_, i) => this.sprite(burnFrames, i))
  private burnSmokeFrame = -1
  private burnAge = 0
  private burnDuration = 0
  private playerFlames?: FlameSprite[]
  private wreckageFlames?: FlameSprite[]
  private playerBurnAge = 0
  private playerBurnDuration = 0

  constructor(private readonly emitSmoke: SmokeEmitter) {}

  private sprite(frames: number[][], frame: number, opacity = 1): FlameSprite {
    const entity = engine.addEntity()
    Transform.create(entity)
    MeshRenderer.setPlane(entity, frames[frame])
    Material.setPbrMaterial(entity, { texture: flameTexture, albedoColor: Color4.create(1, 1, 1, opacity),
      emissiveTexture: flameTexture, emissiveColor: white,
      emissiveIntensity: 0.54, metallic: 0, roughness: 1, specularIntensity: 0, castShadows: false,
      transparencyMode: MaterialTransparencyMode.MTM_ALPHA_BLEND })
    VisibilityComponent.create(entity, { visible: false })
    return { entity, frames, frame }
  }

  // A weapon is held by exactly one combatant in a loadout.
  sample(from: Point, to: Point, ultimate: boolean, hold: number, cast?: number, length = Vector3.distance(from, to)) {
    if (!this.jet || this.jet.cast !== cast) {
      this.jet = { smokeFrame: -1, from, to, length, ultimate, remaining: hold, age: 0, cast }
      for (const face of this.stream) VisibilityComponent.getMutable(face.entity).visible = true
    } else {
      Object.assign(this.jet, { from, to, ultimate, remaining: hold })
    }
  }

  ignite(seconds: number) {
    if (this.burnDuration > 0) {
      this.burnDuration = Math.max(this.burnDuration, this.burnAge + seconds)
      return
    }
    for (const s of this.burning) VisibilityComponent.getMutable(s.entity).visible = true
    this.burnSmokeFrame = -1
    this.burnAge = 0
    this.burnDuration = seconds
  }

  ignitePlayer(anchor: Entity, duration = playerBurnSeconds) {
    this.playerFlames ??= playerFlameOffsets.map((position, i) => {
      const flame = this.sprite(burnFrames, i)
      Transform.createOrReplace(flame.entity, { parent: anchor, position, scale: point(0.78, 1.06, 1) })
      Billboard.create(flame.entity, { billboardMode: BillboardMode.BM_ALL })
      return flame
    })
    this.playerBurnAge = 0
    this.playerBurnDuration = duration
    for (const flame of this.playerFlames) VisibilityComponent.getMutable(flame.entity).visible = true
  }

  private updatePlayerBurn(dt: number) {
    if (!this.playerFlames || this.playerBurnDuration <= 0) return
    this.playerBurnAge += dt
    if (this.playerBurnAge >= this.playerBurnDuration) {
      this.stopPlayerBurn()
      return
    }
    const size = clamp01((this.playerBurnDuration - this.playerBurnAge) / 0.28)
    for (const [i, flame] of this.playerFlames.entries()) {
      Transform.getMutable(flame.entity).scale = point(0.78 * size, 1.06 * size, 1)
      this.setFrame(flame, (Math.floor(this.playerBurnAge * 12) + i) % flame.frames.length)
    }
  }

  private stopPlayerBurn() {
    this.playerBurnDuration = 0
    for (const flame of this.playerFlames ?? []) VisibilityComponent.getMutable(flame.entity).visible = false
  }

  private setFrame(sprite: FlameSprite, frame: number) {
    if (sprite.frame === frame) return
    MeshRenderer.setPlane(sprite.entity, sprite.frames[frame])
    sprite.frame = frame
  }

  private drawJet(jet: Jet, from: Point, tip: Point, axis: Point) {
    // Carry the rim orientation through steep shots. Only a new or degenerate basis needs a seed.
    const seed = Math.abs(axis.y) < 0.9 ? Vector3.Up() : Vector3.Right()
    const project = (v: Point) => Vector3.subtract(v, Vector3.scale(axis, Vector3.dot(axis, v)))
    let radial = project(jet.radial ?? seed)
    if (Vector3.lengthSquared(radial) < 0.00001) radial = project(seed)
    radial = jet.radial = Vector3.normalize(radial)
    const tangent = Vector3.cross(axis, radial)
    // Spread the ultimate's faces farther apart at the tip while keeping the fire artwork at its original aspect.
    const radius = jet.length * (jet.ultimate ? 0.10 : 0.035)
    const faceLength = Math.hypot(jet.length, radius)
    const width = faceLength * jetFrameAspect
    const frame = Math.floor(jet.age * 18) % jetFrameCount

    for (const [i, [cos, sin]] of rimAngles.entries()) {
      const outward = Vector3.add(Vector3.scale(radial, cos), Vector3.scale(tangent, sin))
      const end = Vector3.add(tip, Vector3.scale(outward, radius))
      const along = Vector3.subtract(end, from)
      // Pitch each face outward. This gives even an end-on view a visible cross section.
      const normal = Vector3.subtract(outward, Vector3.scale(axis, radius / jet.length))
      const face = this.stream[i]
      const tr = Transform.getMutable(face.entity)
      tr.position = Vector3.lerp(from, end, 0.5)
      tr.rotation = Quaternion.lookRotation(normal, along)
      tr.scale = point(width, faceLength, 1)
      this.setFrame(face, frame)
    }
    return width + radius
  }

  private drawArmorFlame(s: FlameSprite, from: Point, to: Point, width: number, camera: Point, frame: number) {
    const span = Vector3.subtract(to, from)
    const length = Vector3.length(span)
    const tr = Transform.getMutable(s.entity)
    tr.position = Vector3.lerp(from, to, 0.5)
    tr.scale = point(width, length, 1)
    if (length > 0.001) {
      const axis = Vector3.scale(span, 1 / length)
      let normal = Vector3.cross(axis, Vector3.cross(Vector3.subtract(camera, tr.position), axis))
      if (Vector3.lengthSquared(normal) < 0.00001) {
        normal = Vector3.cross(axis, Math.abs(axis.y) > 0.98 ? Vector3.Right() : Vector3.Up())
      }
      tr.rotation = Quaternion.lookRotation(Vector3.normalize(normal), axis)
    }
    this.setFrame(s, frame)
  }

  private smokeAlongJet(jet: Jet, from: Point, tip: Point, width: number, camera: Point) {
    const frame = Math.floor(jet.age / (jet.ultimate ? 0.13 : 0.15))
    if (frame === jet.smokeFrame) return
    jet.smokeFrame = frame
    const along = jetSmokeOffsets[frame % jetSmokeOffsets.length]
    const center = Vector3.lerp(from, tip, along)
    const direction = Vector3.normalize(Vector3.subtract(tip, from))
    const behind = Vector3.normalize(Vector3.subtract(center, camera))
    const start = Vector3.add(center, Vector3.scale(behind, width * 0.38))
    const end = Vector3.add(start, Vector3.scale(direction, width * 0.28))
    end.y += width * (0.51 + 0.07 * (frame % 3))
    this.emitSmoke(start, end, width * (0.55 + 0.18 * along), jet.ultimate ? 0.90 : 0.80, jet.cast)
  }

  update(dt: number, camera: Point, rig?: Rig, playerMuzzle?: (at: Point) => Point) {
    this.updatePlayerBurn(dt)
    const jet = this.jet
    if (jet) {
      jet.age += dt
      jet.remaining -= dt
      if (jet.remaining <= 0) this.stopJet()
      else {
        const from = jet.cast === undefined ? playerMuzzle?.(jet.to) ?? jet.from : jet.from
        const span = Vector3.subtract(jet.to, from)
        if (jet.length > 0.001 && Vector3.lengthSquared(span) > 0.000001) {
          const axis = Vector3.normalize(span)
          const tip = Vector3.add(from, Vector3.scale(axis, jet.length))
          const width = this.drawJet(jet, from, tip, axis)
          if (jet.remaining > 0.07) this.smokeAlongJet(jet, from, tip, width * 0.55, camera)
        } else {
          for (const face of this.stream) Transform.getMutable(face.entity).scale = Vector3.Zero()
        }
      }
    }
    if (this.burnDuration <= 0) return
    this.burnAge += dt
    if (this.burnAge >= this.burnDuration || !rig) {
      this.stopBurn()
      return
    }

    const size = Math.min(1, 0.45 + this.burnAge / 0.13, (this.burnDuration - this.burnAge) / 0.22)
    const smokeFrame = Math.floor(this.burnAge / 0.18)
    for (const [i, sprite] of this.burning.entries()) {
      const chest = i === 0
      const anchor = chest ? rig.chest : rig.socket(i === 1 ? 'L' : 'R')
      const surface = Vector3.add(anchor, Vector3.scale(Vector3.normalize(Vector3.subtract(camera, anchor)), chest ? 2.75 : 1.20))
      const height = (chest ? 3.5 : 2.65) * size
      const tip = Vector3.add(surface, point(0.16 * Math.sin(this.burnAge * 6 + i), height, 0))
      const frame = (Math.floor(this.burnAge * 12) + i) % burnFrames.length
      this.drawArmorFlame(sprite, surface, tip, height * 0.76, camera, frame)
      if (smokeFrame !== this.burnSmokeFrame && i === smokeFrame % 3) {
        const start = Vector3.lerp(surface, tip, 0.64)
        const drift = Vector3.scale(Vector3.normalize(Vector3.subtract(surface, camera)), 0.40)
        const end = Vector3.add(start, drift)
        end.y += chest ? 2.75 : 2.15
        this.emitSmoke(start, end, chest ? 1.45 : 1.05, 1.0)
        this.burnSmokeFrame = smokeFrame
      }
    }
  }

  drawWreckage(sites: readonly WreckageSite[], camera: Point, age: number, strength: number) {
    this.wreckageFlames ??= sites.map((_, i) => this.sprite(burnFrames, i % burnFrames.length, 0.92))
    for (const [i, sprite] of this.wreckageFlames.entries()) {
      const { at, size } = sites[i]
      const view = Vector3.normalize(point(camera.x - at.x, 0, camera.z - at.z))
      const base = Vector3.add(at, Vector3.scale(view, size * 0.42))
      base.y -= size * 0.14
      const height = size * strength * (1.45 + 0.15 * Math.sin(7 * age + i))
      const tip = Vector3.add(base, point(0.17 * strength * Math.sin(age * 5 + i), height, 0))
      const frame = (Math.floor(age * 12) + i) % burnFrames.length
      this.drawArmorFlame(sprite, base, tip, height * 0.82, camera, frame)
      VisibilityComponent.getMutable(sprite.entity).visible = true
    }
  }

  hideWreckage() {
    for (const sprite of this.wreckageFlames ?? []) VisibilityComponent.getMutable(sprite.entity).visible = false
  }

  private stopJet() {
    for (const face of this.stream) VisibilityComponent.getMutable(face.entity).visible = false
    this.jet = undefined
  }

  private stopBurn() {
    for (const s of this.burning) VisibilityComponent.getMutable(s.entity).visible = false
    this.burnDuration = 0
  }

  clear(cast?: number) {
    if (this.jet && (cast === undefined || this.jet.cast === cast)) this.stopJet()
    if (cast === undefined) {
      if (this.burnDuration > 0) this.stopBurn()
      this.stopPlayerBurn()
    }
  }
}
