import {
  ColliderLayer, engine, GltfContainer, GltfNodeModifiers, InputAction,
  LightSource, ParticleSystem, TouchScreenControls, Transform
} from '@dcl/sdk/ecs'
import { mobileModel } from './mobileModels'
import type { Encounter } from './backfire/encounter'

const backdrop = 'assets/Models/Junkyard/Amber Sky-mobile.glb'
const touchActions = [
  InputAction.IA_JUMP, InputAction.IA_POINTER, InputAction.IA_PRIMARY, InputAction.IA_SECONDARY,
  InputAction.IA_ACTION_3, InputAction.IA_ACTION_4, InputAction.IA_ACTION_5, InputAction.IA_ACTION_6
]
const movementActions = new Set([InputAction.IA_JUMP, InputAction.IA_SECONDARY])

export function setupMobileArena() {
  for (const [entity, model] of engine.getEntitiesWith(GltfContainer)) {
    const src = mobileModel(model.src)
    if (src === model.src) continue
    GltfContainer.getMutable(entity).src = src
    GltfNodeModifiers.createOrReplace(entity, { modifiers: [{ path: '', castShadows: false }] })
  }

  for (const [entity, light] of engine.getEntitiesWith(LightSource)) {
    if (light.shadow) LightSource.getMutable(entity).shadow = false
  }
  for (const [entity, effect] of engine.getEntitiesWith(ParticleSystem)) {
    const particle = ParticleSystem.getMutable(entity)
    if (effect.rate !== undefined) particle.rate = Math.max(1, Math.round(effect.rate * 0.65))
    if (effect.maxParticles !== undefined) particle.maxParticles = Math.max(1, Math.round(effect.maxParticles * 0.65))
  }

  const sky = engine.addEntity()
  Transform.create(sky)
  GltfContainer.create(sky, {
    src: backdrop, visibleMeshesCollisionMask: ColliderLayer.CL_NONE, invisibleMeshesCollisionMask: ColliderLayer.CL_NONE
  })
  GltfNodeModifiers.create(sky, { modifiers: [{ path: '', castShadows: false }] })
}

export function updateMobileControls(game: Encounter) {
  let visible: boolean | undefined
  let fireVisible: boolean | undefined
  return () => {
    const canPlay = game.canUseTouchControls
    const canFire = canPlay && game.combat
    if (visible === canPlay && fireVisible === canFire) return
    visible = canPlay
    fireVisible = canFire
    TouchScreenControls.createOrReplace(engine.RootEntity, {
      hideJoystick: !canPlay,
      hideCrosshair: true,
      touchInputs: touchActions.map(inputAction => ({
        inputAction,
        hide: inputAction === InputAction.IA_PRIMARY ? !canFire : !canPlay || !movementActions.has(inputAction)
      }))
    })
  }
}
