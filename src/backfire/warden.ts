import {
  Animator, ColliderLayer, engine, Entity, GltfContainer, GltfContainerLoadingState, GltfNodeModifiers,
  LoadingState, Material, MaterialTransparencyMode, Transform, VisibilityComponent, type PBGltfNodeModifiers
} from '@dcl/sdk/ecs'
import { Color3, Color4 } from '@dcl/sdk/math'
import { isMobile } from '@dcl/sdk/platform'
import { redBodyPulse, WardenMotion, wardenStandingY, type HitPulseTint, type WeakPointPart } from './wardenMotion'
import { clamp01, type Side, type Weapon } from './rules'

const model = 'assets/Models/ArmoryBoss/Encounter/WardenCombat.glb'
const mobileModel = 'assets/Models/ArmoryBoss/Encounter/WardenCombat-mobile.glb'
const armorModels: Record<Weapon, string> = {
  flame: 'assets/Models/ArmoryBoss/Encounter/WardenArmor-Flameburst.glb',
  ice: 'assets/Models/ArmoryBoss/Encounter/WardenArmor-Cryocannon.glb',
  rocket: 'assets/Models/ArmoryBoss/Encounter/WardenArmor-Rocket.glb',
  tesla: 'assets/Models/ArmoryBoss/Encounter/WardenArmor-Volt.glb'
}
const sides = ['L', 'R'] as const

export function wardenArmorAssets() {
  return isMobile() ? [mobileModel] : Object.values(armorModels)
}
const idle = 'Idle'
const introTauntClip = 'Robot_Intro_Taunt'
const rigRoot = 'Robot Warrior Rig | Weapon Selectors/'
const weakPointMeshes = {
  torso: 'Torso_Shell [Rigged].029',
  head: 'Head [Rigged].029',
  leftShoulder: 'Arm_Assembly.L [Rigged].029',
  rightShoulder: 'Arm_Assembly.R [Rigged].029',
  leftShin: 'Lower_Leg.L [Rigged].029',
  rightShin: 'Lower_Leg.R [Rigged].029'
} satisfies Record<Exclude<WeakPointPart, 'leftForearm' | 'rightForearm'>, string>
const bodyMeshPaths = [
  ...Object.values(weakPointMeshes),
  'Foot.L [Rigged].029', 'Foot.R [Rigged].029',
  'Upper_Leg.L [Rigged].029', 'Upper_Leg.R [Rigged].029',
  'Waist_Hip [Rigged].029'
].map(name => rigRoot + name)
const normalFormats = { body: 'png', flame: 'png', ice: 'jpg', rocket: 'jpg', tesla: 'png' } as const
const paintFolder = 'assets/Models/ArmoryBoss/Encounter/Textures/'
const paintPaths = (part: keyof typeof normalFormats) =>
  [paintFolder + part + '-albedo.jpg', paintFolder + part + '-normal.' + normalFormats[part], paintFolder + part + '-pulse.jpg'] as const
export const wardenTextureAssets = (Object.keys(normalFormats) as (keyof typeof normalFormats)[]).flatMap(paintPaths)

function makePaintMaps(part: keyof typeof normalFormats) {
  const [albedo, normal, pulseMask] = paintPaths(part)
  return {
    texture: Material.Texture.Common({ src: albedo }),
    bumpTexture: Material.Texture.Common({ src: normal }),
    pulseMask: Material.Texture.Common({ src: pulseMask })
  }
}

const bodyPaint = makePaintMaps('body')
const armorPaint = {
  flame: makePaintMaps('flame'),
  ice: makePaintMaps('ice'),
  rocket: makePaintMaps('rocket'),
  tesla: makePaintMaps('tesla')
} satisfies Record<Weapon, typeof bodyPaint>
const hitMaterialSteps = 8
const weakPointPulseSteps = 7
const weakPointPulseSeconds = 1.2
const pulseColors = {
  damage: Color3.create(1, 0.08, 0.03),
  [redBodyPulse]: Color3.create(1, 0.035, 0.01),
  ice: Color3.create(0.06, 0.48, 1),
  volt: Color3.White()
} satisfies Record<HitPulseTint, Color3>

type ArmorSlot = { entity: Entity; weapon?: Weapon }
type WeakPointMaterial = { entity: Entity; path: string; weapon?: Weapon; level: number }

function weakPointModifier({ path, weapon, level }: WeakPointMaterial): PBGltfNodeModifiers['modifiers'][number] {
  const paint = weapon ? armorPaint[weapon] : bodyPaint
  const pulse = level / weakPointPulseSteps
  const paintWeight = 1 - pulse
  return {
    path,
    material: { material: { $case: 'pbr', pbr: {
      texture: paint.texture,
      bumpTexture: paint.bumpTexture,
      albedoColor: Color4.create(paintWeight, paintWeight, paintWeight, 1),
      emissiveColor: Color3.Red(),
      emissiveIntensity: pulse,
      transparencyMode: MaterialTransparencyMode.MTM_OPAQUE,
      metallic: 0,
      roughness: 0.72,
      specularIntensity: 0
    } } }
  }
}

export class Warden extends WardenMotion {
  private readonly mobile = isMobile()
  private readonly armor?: Record<Side, ArmorSlot>
  private readonly animatedParts: Entity[]
  private hitPulseLevel = 0
  private hitPulseTint: HitPulseTint = 'damage'
  private weakPointMaterial?: WeakPointMaterial

  constructor(readonly root: Entity, private readonly body: Entity) {
    const transform = Transform.get(root)
    super(wardenStandingY, transform.scale.x)
    const src = this.mobile ? mobileModel : model
    if (GltfContainer.getOrNull(body)?.src !== src) {
      GltfContainer.createOrReplace(body, {
        src,
        visibleMeshesCollisionMask: ColliderLayer.CL_NONE,
        invisibleMeshesCollisionMask: ColliderLayer.CL_NONE
      })
    }
    const newSlot = () => {
      const entity = engine.addEntity()
      Transform.create(entity, { parent: body })
      VisibilityComponent.create(entity, { visible: false })
      return { entity }
    }
    if (!this.mobile) this.armor = { L: newSlot(), R: newSlot() }
    this.animatedParts = [body]
    this.place()
    this.play(idle, 1, true)
  }

  prepareArmor(loadout: { L: Weapon; R: Weapon }) {
    if (!this.armor) return
    const { left, right } = this.frame()
    if (left || right) return
    // Instantiate the selected pair during the card flight so the receive clips can start together.
    for (const side of sides) this.setArmorSource(side, loadout[side])
  }

  private setArmorSource(side: Side, weapon?: Weapon) {
    const slot = this.armor?.[side]
    if (!slot || slot.weapon === weapon) return
    const { entity } = slot
    VisibilityComponent.getMutable(entity).visible = false
    Animator.deleteFrom(entity)
    GltfNodeModifiers.deleteFrom(entity)
    if (this.weakPointMaterial?.entity === entity) this.weakPointMaterial = undefined
    slot.weapon = weapon
    if (weapon) {
      GltfContainer.createOrReplace(entity, {
        src: armorModels[weapon],
        visibleMeshesCollisionMask: ColliderLayer.CL_NONE,
        invisibleMeshesCollisionMask: ColliderLayer.CL_NONE
      })
      if (this.hitPulseLevel > 0) this.updateArmorMaterial(slot)
    } else GltfContainer.deleteFrom(entity)
  }

  hitPulse(alpha: number, tint: HitPulseTint = 'damage') {
    const amount = clamp01(alpha)
    const level = Math.round(amount * hitMaterialSteps)
    const strength = Math.round(amount * 16) / 16
    if (level === this.hitPulseLevel && (level === 0 || tint === this.hitPulseTint)) return strength
    this.hitPulseLevel = level
    this.hitPulseTint = tint
    this.updateBodyMaterials()
    if (this.armor) for (const side of sides) this.updateArmorMaterial(this.armor[side])
    return strength
  }

  showWeakPoint(part: WeakPointPart | undefined, time: number, remaining: number) {
    const wave = part && remaining > 0 ? (1 + Math.cos(time * 2 * Math.PI / weakPointPulseSeconds)) / 2 : 0
    const level = Math.round(wave ** 2 * weakPointPulseSteps)
    let next: WeakPointMaterial | undefined
    if (part && level > 0) {
      if (part === 'leftForearm' || part === 'rightForearm') {
        const side = part === 'leftForearm' ? 'L' : 'R'
        const slot = this.armor?.[side]
        if (slot?.weapon) next = { entity: slot.entity, weapon: slot.weapon, path: '', level }
        if (this.mobile) {
          const { left, right } = this.frame()
          const weapon = side === 'L' ? left : right
          if (weapon) next = { entity: this.body, weapon, path: this.armorMeshPath(weapon, side), level }
        }
      } else next = { entity: this.body, path: rigRoot + weakPointMeshes[part], level }
    }
    const previous = this.weakPointMaterial
    if (previous?.entity === next?.entity && previous?.path === next?.path && previous?.level === next?.level) return
    this.weakPointMaterial = next
    // Keep tracking the pulse so it can resume at its current phase when the impact fades.
    if (this.hitPulseLevel > 0) return
    if (this.armor) for (const side of sides) {
      const slot = this.armor[side]
      if (slot.entity === previous?.entity || slot.entity === next?.entity) this.updateArmorMaterial(slot)
    }
    if (previous?.entity === this.body || next?.entity === this.body) this.updateBodyMaterials()
  }

  private hitMaterial(paint: typeof bodyPaint) {
    const strength = this.hitPulseLevel / hitMaterialSteps
    const tint = this.hitPulseTint
    // The neutral mask preserves painted seams without multiplying yellow paint into the flash's hue.
    const diffuse = 1 - 0.80 * strength
    const redBody = tint === redBodyPulse && paint === bodyPaint
    const albedoColor = redBody
      ? Color4.create(1 - 0.20 * strength, 1 - 0.96 * strength, 1 - 0.98 * strength, 1)
      : Color4.create(diffuse, diffuse, diffuse, 1)
    return { material: { $case: 'pbr' as const, pbr: {
      texture: paint.texture,
      bumpTexture: paint.bumpTexture,
      emissiveTexture: paint.pulseMask,
      albedoColor,
      emissiveColor: pulseColors[tint],
      emissiveIntensity: (tint === 'volt' ? 1.85 : 1.35) * strength ** 1.4,
      transparencyMode: MaterialTransparencyMode.MTM_OPAQUE,
      metallic: 0.1,
      roughness: 0.72,
      specularIntensity: 0.1
    } } }
  }

  private updateArmorMaterial({ entity, weapon }: ArmorSlot) {
    if (!weapon) return
    const weakPoint = this.weakPointMaterial
    if (this.hitPulseLevel > 0) {
      GltfNodeModifiers.createOrReplace(entity, { modifiers: [{ path: '', material: this.hitMaterial(armorPaint[weapon]) }] })
    } else if (weakPoint?.entity === entity) {
      GltfNodeModifiers.createOrReplace(entity, { modifiers: [weakPointModifier(weakPoint)] })
    } else {
      GltfNodeModifiers.deleteFrom(entity)
    }
  }

  private updateBodyMaterials() {
    const weakPoint = this.weakPointMaterial
    if (this.hitPulseLevel > 0) {
      const material = this.hitMaterial(bodyPaint)
      const modifiers = bodyMeshPaths.map(path => ({ path, material }))
      if (this.mobile) {
        const { left, right } = this.frame()
        if (left) modifiers.push({ path: this.armorMeshPath(left, 'L'), material: this.hitMaterial(armorPaint[left]) })
        if (right) modifiers.push({ path: this.armorMeshPath(right, 'R'), material: this.hitMaterial(armorPaint[right]) })
      }
      GltfNodeModifiers.createOrReplace(this.body, { modifiers })
    } else if (weakPoint?.entity === this.body) {
      GltfNodeModifiers.createOrReplace(this.body, { modifiers: [weakPointModifier(weakPoint)] })
    } else {
      GltfNodeModifiers.deleteFrom(this.body)
    }
  }

  loaded() {
    return GltfContainerLoadingState.getOrNull(this.body)?.currentState === LoadingState.FINISHED
  }

  playIntroTaunt() {
    // The dialogue animation is visual and runs locally. The encounter holds the neutral pose for its simulation.
    this.play(idle, 0)
    this.blend = undefined
    this.setAnimation(introTauntClip, 1, false)
  }

  protected place() {
    const tr = Transform.getMutable(this.root)
    tr.position = this.position
    tr.rotation = this.rotation
  }

  private armorMeshPath(weapon: Weapon, side: Side) {
    return 'Armor_' + weapon + '_' + side
  }

  private bodyClip(clip: string) {
    if (this.mobile) return clip
    // The body shares clips by arm stance. The equipped forearms keep their own loadout clips.
    return clip.replace(/__[a-z]+_L__[a-z]+_R$/, '__Armed' + this.poseVariant())
  }

  protected setAnimation(clip: string, speed: number, loop: boolean, reset = true) {
    const { left, right } = this.frame()
    this.animatedParts.length = 1
    if (this.armor) for (const side of sides) {
      const weapon = side === 'L' ? left : right
      this.setArmorSource(side, weapon)
      if (!weapon) continue
      const { entity } = this.armor[side]
      if (!VisibilityComponent.get(entity).visible) VisibilityComponent.getMutable(entity).visible = true
      this.animatedParts.push(entity)
    }
    const blend = this.blend
    const weight = this.blendWeight()
    for (const entity of this.animatedParts) {
      const activeClip = entity === this.body ? this.bodyClip(clip) : clip
      const fadingClip = blend && (entity === this.body ? this.bodyClip(blend.renderer) : blend.renderer)
      const previous = Animator.getOrNull(entity)?.states ?? []
      Animator.createOrReplace(entity, {
        states: [
          // Omitting a previously played clip leaves its playback state alone.
          ...previous.filter(state => state.clip !== activeClip && state.clip !== fadingClip)
            .map(state => ({ clip: state.clip, playing: false, weight: 0, shouldReset: false })),
          ...(blend && fadingClip ? [{ clip: fadingClip, playing: true, loop: blend.loop, speed: blend.speed,
            weight: 1 - weight, shouldReset: false }] : []),
          { clip: activeClip, playing: true, loop, speed, weight, shouldReset: reset }
        ]
      })
    }
    super.setAnimation(clip, speed, loop, reset)
    if (this.mobile && this.hitPulseLevel > 0) this.updateBodyMaterials()
  }

  protected applyBlend() {
    const blend = this.blend
    if (!blend) return
    const weight = this.blendWeight()
    for (const entity of this.animatedParts) {
      const activeClip = this.renderer && (entity === this.body ? this.bodyClip(this.renderer) : this.renderer)
      const fadingClip = entity === this.body ? this.bodyClip(blend.renderer) : blend.renderer
      for (const state of Animator.getMutable(entity).states) {
        if (state.clip === fadingClip) {
          state.weight = 1 - weight
          state.playing = weight < 1
        } else if (state.clip === activeClip) {
          state.weight = weight
          state.shouldReset = false
        }
      }
    }
  }

  static find() {
    const root = engine.getEntityOrNullByName('Armory Boss')
    const body = engine.getEntityOrNullByName('Armory Boss Body')
    if (root == null || body == null) return
    return new Warden(root, body)
  }
}

