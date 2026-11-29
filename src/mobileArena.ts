import {
  ColliderLayer, engine, GltfContainer, GltfContainerLoadingState, GltfNodeModifiers, InputAction,
  LightSource, LoadingState, Material, MaterialTransparencyMode, MeshRenderer, ParticleSystem, TouchScreenControls, Transform
} from '@dcl/sdk/ecs'
import { Color4, Vector3 } from '@dcl/sdk/math'
import { mobileModel } from './mobileModels'
import type { Encounter } from './backfire/encounter'
import { sceneBounds } from './sceneBounds'

const backdrop = 'assets/Models/Junkyard/Amber Sky-mobile.glb'
const arenaFloor = 'assets/Models/Junkyard/Props/floating-junkyard-island-baked-wear.glb'
const arenaGates = new Set([
  'assets/Models/Junkyard/Boss Gate Workshop - Flag Wind.glb',
  'assets/Models/Junkyard/Player Gate Animated Matte - Lit Bulb.glb'
])
const touchActions = [
  InputAction.IA_JUMP, InputAction.IA_POINTER, InputAction.IA_PRIMARY, InputAction.IA_SECONDARY,
  InputAction.IA_ACTION_3, InputAction.IA_ACTION_4, InputAction.IA_ACTION_5, InputAction.IA_ACTION_6
]

export function setupMobileArena() {
  setupMobileBackdrop()
  for (const [entity, model] of engine.getEntitiesWith(GltfContainer)) {
    if (model.src === arenaFloor) {
      // Warm the existing soil texture to account for the brighter mobile lighting.
      GltfNodeModifiers.createOrReplace(entity, {
        modifiers: [{
          path: '',
          material: {
            material: {
              $case: 'pbr',
              pbr: {
                albedoColor: Color4.create(0.95, 0.96, 0.67, 1),
                roughness: 0.76,
                metallic: 0.004,
                specularIntensity: 0.5,
                transparencyMode: MaterialTransparencyMode.MTM_OPAQUE
              }
            }
          }
        }]
      })
    }
    const src = mobileModel(model.src)
    if (src === model.src) continue
    const castsShadow = arenaGates.has(model.src)
    GltfContainer.getMutable(entity).src = src
    if (!castsShadow) GltfNodeModifiers.createOrReplace(entity, { modifiers: [{ path: '', castShadows: false }] })
  }

  for (const [entity, light] of engine.getEntitiesWith(LightSource)) {
    if (light.shadow) LightSource.getMutable(entity).shadow = false
  }
  for (const [entity, effect] of engine.getEntitiesWith(ParticleSystem)) {
    const particle = ParticleSystem.getMutable(entity)
    if (effect.rate !== undefined) particle.rate = Math.max(1, Math.round(effect.rate * 0.65))
    if (effect.maxParticles !== undefined) particle.maxParticles = Math.max(1, Math.round(effect.maxParticles * 0.65))
  }
}

function setupMobileBackdrop() {
  const sky = engine.addEntity()
  Transform.create(sky)
  GltfContainer.create(sky, {
    src: backdrop, visibleMeshesCollisionMask: ColliderLayer.CL_NONE, invisibleMeshesCollisionMask: ColliderLayer.CL_NONE
  })
  GltfNodeModifiers.create(sky, { modifiers: [{ path: '', castShadows: false }] })

  // The mobile client keeps its own sky until the scene's backdrop model finishes loading.
  // Primitive meshes fill that gap immediately, even when a cold client is busy importing models.
  const { minX, maxX, minZ, maxZ } = sceneBounds
  const edge = 0.08, floor = 67.8, ceiling = 240.2
  const width = maxX - minX - 2 * edge, depth = maxZ - minZ - 2 * edge, height = ceiling - floor
  const x = (minX + maxX) / 2, y = (floor + ceiling) / 2, z = (minZ + maxZ) / 2
  const fallback = [
    [minX + edge, y, z, edge, height, depth],
    [maxX - edge, y, z, edge, height, depth],
    [x, y, minZ + edge, width, height, edge],
    [x, y, maxZ - edge, width, height, edge],
    [x, floor, z, width, edge, depth],
    [x, ceiling, z, width, edge, depth]
  ].map(([x, y, z, w, h, d]) => {
    const panel = engine.addEntity()
    Transform.create(panel, { position: Vector3.create(x, y, z), scale: Vector3.create(w, h, d) })
    MeshRenderer.setBox(panel)
    Material.setBasicMaterial(panel, { diffuseColor: Color4.fromHexString('#C1833A'), castShadows: false })
    return panel
  })

  function releaseFallback() {
    const state = GltfContainerLoadingState.getOrNull(sky)?.currentState
    if (state === LoadingState.FINISHED) {
      for (const panel of fallback) engine.removeEntity(panel)
    } else if (state !== LoadingState.NOT_FOUND && state !== LoadingState.FINISHED_WITH_ERROR) return
    engine.removeSystem(releaseFallback)
  }
  engine.addSystem(releaseFallback)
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
        hide: inputAction === InputAction.IA_PRIMARY ? !canFire : !canPlay
      }))
    })
  }
}
