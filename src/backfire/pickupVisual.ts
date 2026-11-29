import { mobileModel } from '../mobileModels'
import {
  ColliderLayer, engine, Entity, GltfContainer, GltfNodeModifiers, Material, MaterialTransparencyMode,
  ParticleSystem, PBParticleSystem_BlendMode, PBParticleSystem_PlaybackState, Transform, VisibilityComponent
} from '@dcl/sdk/ecs'
import { Color3, Color4, Quaternion, Vector3 } from '@dcl/sdk/math'
import { clamp01, ground, point, Point } from './rules'

type PickupStyle = {
  src: string
  scale: number
  lift: number
  color: Color3
  sparkle: Color4
  vial?: true
}

type PickupParts = { model: Entity; glow: Entity; sparkles: Entity }

const styles = {
  coin: {
    src: 'Coin/Gear Coin.glb', scale: 1.70, lift: 0.61,
    color: Color3.create(1, 0.75, 0.15), sparkle: Color4.create(1, 0.91, 0.48, 1)
  },
  heart: {
    src: 'Pickups/Repair Heart Ruby.glb', scale: 1.55, lift: 0.76,
    color: Color3.create(1, 0.15, 0.23), sparkle: Color4.create(1, 0.50, 0.57, 1)
  },
  speed: {
    src: 'Pickups/Speed Boost Neon.glb', scale: 1.55, lift: 0.82,
    color: Color3.create(0.83, 0.19, 1), sparkle: Color4.create(1, 0.49, 0.96, 1)
  },
  flame: vialStyle('Flameburst', Color3.create(1, 0.38, 0.09), Color4.create(1, 0.72, 0.29, 1)),
  ice: vialStyle('Cryocannon', Color3.create(0.07, 0.75, 1), Color4.create(0.61, 0.95, 1, 1)),
  rocket: vialStyle('Rocket Shotgun', Color3.create(1, 0.76, 0.11), Color4.create(1, 0.92, 0.43, 1)),
  tesla: vialStyle('Volt Rifle', Color3.create(0.79, 0.19, 1), Color4.create(1, 0.54, 0.98, 1))
} satisfies Record<string, PickupStyle>

const pickupGlowModel = 'assets/Backfire/Fx/Pickup Glow Ring.glb'
export const pickupModelAssets = [pickupGlowModel,
  ...Object.values(styles).map(style => 'assets/Backfire/' + style.src)]

function vialStyle(name: string, color: Color3, sparkle: Color4): PickupStyle {
  return { src: 'Pickups/' + name + ' Vial.glb', scale: 2.48, lift: 0.36, vial: true, color, sparkle }
}

export class PickupVisual {
  private style: PickupStyle
  private parts?: PickupParts
  private spot?: Point
  private appearedAt = 0

  constructor(kind: keyof typeof styles) {
    this.style = styles[kind]
  }

  setKind(kind: keyof typeof styles) {
    const style = styles[kind]
    if (this.style === style) return
    this.style = style
    const parts = this.parts
    if (!parts) return
    GltfContainer.getMutable(parts.model).src = mobileModel('assets/Backfire/' + style.src)
    Transform.getMutable(parts.model).scale = Vector3.create(style.scale, style.scale, style.scale)
    this.tintGlow(parts.glow)
    const { r, g, b } = style.sparkle
    ParticleSystem.getMutable(parts.sparkles).colorOverTime = { start: style.sparkle, end: Color4.create(r, g, b, 0) }
  }

  show(at: Point, camera: Point, time: number, phase = 0) {
    const parts = this.parts ??= this.create()
    if (this.spot?.x !== at.x || this.spot.z !== at.z || this.spot.y !== at.y) {
      const y = ground(at).y + 0.025
      Transform.getMutable(parts.glow).position = point(at.x, y, at.z)
      Transform.getMutable(parts.sparkles).position = point(at.x, y + (this.style.vial ? 2.05 : 1.65), at.z)
      this.appearedAt = time
    }
    if (!this.spot) this.setVisible(parts, true)
    this.spot = at

    if (this.style.vial) return this.animateVial(parts, at, time - this.appearedAt)

    const sway = time * 2.1 + phase
    const modelAt = point(at.x, at.y + this.style.lift + Math.sin(sway * 1.3) * 0.16, at.z)
    const model = Transform.getMutable(parts.model)
    const facing = Math.atan2(camera.x - at.x, camera.z - at.z) * 180 / Math.PI
    model.position = modelAt
    model.rotation = Quaternion.fromEulerDegrees(0, facing + Math.sin(sway) * 36, 0)
    return modelAt
  }

  private animateVial(parts: PickupParts, at: Point, age: number) {
    const intro = clamp01(age / 0.56)
    const rise = 1 - (1 - intro) ** 3
    const pop = Math.sin(Math.PI * intro)
    const hover = (1 - Math.cos(age * 3.6)) * 0.5
    const scale = this.style.scale * (0.60 + 0.40 * rise + 0.22 * pop)
    const modelAt = point(at.x, at.y + this.style.lift + hover * 0.60 - (1 - rise) * 0.72, at.z)
    const lean = Quaternion.fromEulerDegrees(23 * Math.sin(age * 2.8), 0, 22 + 16 * Math.cos(age * 2.8))
    const spin = Quaternion.fromEulerDegrees(0, (age * 130) % 360, 0)
    const rotation = Quaternion.multiply(lean, spin)

    // The GLB origin is at the base. Keep the center steady through the scale pop and tumble.
    const pivot = point(0, 0.36, 0)
    const center = Vector3.add(modelAt, Vector3.scale(pivot, this.style.scale))
    const model = Transform.getMutable(parts.model)
    model.position = Vector3.subtract(center, Vector3.rotate(Vector3.scale(pivot, scale), rotation))
    model.rotation = rotation
    model.scale = Vector3.create(scale, scale, scale)

    const ringWidth = 0.78 * (0.64 + 0.36 * rise + 0.14 * hover + 0.18 * pop)
    Transform.getMutable(parts.glow).scale = Vector3.create(
      ringWidth, 1.6 * (0.65 + 0.35 * rise + 0.22 * hover + 0.32 * pop), ringWidth
    )
    return center
  }

  hide() {
    if (!this.parts || !this.spot) return
    this.setVisible(this.parts, false)
    this.spot = undefined
  }

  private create(): PickupParts {
    const model = engine.addEntity()
    GltfContainer.create(model, {
      src: mobileModel('assets/Backfire/' + this.style.src),
      visibleMeshesCollisionMask: ColliderLayer.CL_NONE,
      invisibleMeshesCollisionMask: ColliderLayer.CL_NONE
    })
    GltfNodeModifiers.create(model, { modifiers: [{ path: '', castShadows: false }] })
    const scale = this.style.scale
    Transform.create(model, { scale: Vector3.create(scale, scale, scale) })
    VisibilityComponent.create(model, { visible: false })

    const glow = this.createGlow()

    const sparkles = engine.addEntity()
    const color = this.style.sparkle
    Transform.create(sparkles)
    ParticleSystem.create(sparkles, {
      active: false,
      playbackState: PBParticleSystem_PlaybackState.PS_STOPPED,
      shape: ParticleSystem.Shape.Box({ size: Vector3.create(2.9, 1.85, 2.55) }),
      rate: 4,
      maxParticles: 6,
      lifetime: 1.45,
      initialSize: { start: 0.36, end: 0.78 },
      sizeOverTime: { start: 1, end: 0.28 },
      initialVelocitySpeed: { start: 0.07, end: 0.24 },
      additionalForce: Vector3.create(0, 0.40, 0),
      colorOverTime: { start: color, end: Color4.create(color.r, color.g, color.b, 0) },
      blendMode: PBParticleSystem_BlendMode.PSB_ADD,
      texture: { src: 'assets/Backfire/Fx/pickup-star.png' },
      billboard: true
    })
    return { model, glow, sparkles }
  }

  private createGlow() {
    const entity = engine.addEntity()
    Transform.create(entity, { scale: Vector3.create(0.78, 1.6, 0.78) })
    GltfContainer.create(entity, {
      src: mobileModel(pickupGlowModel),
      visibleMeshesCollisionMask: ColliderLayer.CL_NONE,
      invisibleMeshesCollisionMask: ColliderLayer.CL_NONE
    })
    this.tintGlow(entity)
    VisibilityComponent.create(entity, { visible: false })
    return entity
  }

  private tintGlow(entity: Entity) {
    const texture = Material.Texture.Common({ src: 'assets/Backfire/Fx/pickup-ring-glow.png' })
    const color = this.style.color
    GltfNodeModifiers.createOrReplace(entity, {
      modifiers: [{
        path: '',
        castShadows: false,
        material: { material: { $case: 'pbr', pbr: {
          texture,
          albedoColor: Color4.create(color.r, color.g, color.b, 1),
          emissiveTexture: texture,
          emissiveColor: color,
          emissiveIntensity: 0.65,
          metallic: 0,
          roughness: 1,
          specularIntensity: 0,
          castShadows: false,
          transparencyMode: MaterialTransparencyMode.MTM_ALPHA_BLEND
        } } }
      }]
    })
  }

  private setVisible(parts: PickupParts, visible: boolean) {
    VisibilityComponent.getMutable(parts.model).visible = visible
    VisibilityComponent.getMutable(parts.glow).visible = visible
    const sparkles = ParticleSystem.getMutable(parts.sparkles)
    sparkles.active = visible
    sparkles.playbackState = visible ? PBParticleSystem_PlaybackState.PS_PLAYING : PBParticleSystem_PlaybackState.PS_STOPPED
  }
}
