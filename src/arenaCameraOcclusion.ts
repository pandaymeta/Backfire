import {
  Animator, ColliderLayer, engine, Entity, GltfContainer, GltfContainerLoadingState, GltfNodeModifiers, LoadingState,
  Raycast, RaycastQueryType, RaycastResult, Transform, VisibilityComponent
} from '@dcl/sdk/ecs'
import { Vector3 } from '@dcl/sdk/math'
import { isMobile } from '@dcl/sdk/platform'
import { mobileModel } from './mobileModels'

const propFolder = 'assets/Models/Junkyard/Props/'
const propCameraMask = ColliderLayer.CL_CUSTOM1

const propFades = new Map<string, string>([
  ['concrete-road-barrier.glb', 'concrete-road-barrier-camera-fade.glb'],
  ['floodlight-tower-lit.glb', 'floodlight-tower-camera-fade-muted.glb'],
  ['industrial-crane.glb', 'industrial-crane-camera-fade.glb'],
  ['red-fuel-barrel.glb', 'red-fuel-barrel-camera-fade.glb'],
  ['red-road-barrier.glb', 'red-road-barrier-camera-fade.glb'],
  ['stacked-tires.glb', 'stacked-tires-camera-fade.glb'],
  ['wooden-barricade.glb', 'wooden-barricade-camera-fade.glb'],
  ['wooden-crate.glb', 'wooden-crate-camera-fade.glb']
].map(([src, fade]): [string, string] => [propFolder + src, propFolder + fade]).concat([
  ['assets/Models/Junkyard/Arena Ring Plate - 22_5deg.glb', 'assets/Models/Junkyard/arena-ring-plate-camera-fade.glb'],
  ['assets/asset-packs/shore_grass/shore_grass/shore_grass.glb', 'assets/asset-packs/shore_grass/shore_grass/shore-grass-camera-fade.glb']
]))
const tintedFadeAssets = new Set(propFades.values())

const arenaObstacles = new Map<string, string>([
  ...propFades,
  ["assets/Models/Junkyard/Boss Gate Workshop - Flag Wind.glb", "assets/Models/Junkyard/Boss Gate Workshop - Flag Wind - Camera Fade.glb"],
  ["assets/Models/Junkyard/Player Gate Animated Matte - Lit Bulb.glb", "assets/Models/Junkyard/Player Gate Animated Matte - Lit Bulb - Camera Fade.glb"],
  ["assets/Models/Junkyard/Arena Fence Matte.glb", "assets/Models/Junkyard/Arena Fence Matte - Camera Fade.glb"]
])

export function arenaCameraFadeAsset(src: string) {
  return arenaObstacles.get(src)
}

const sampleInterval = 0.055
const mobileSampleInterval = 0.085
const restoreDelay = 0.18
const sampleHeights = [0.45, 1.35]

type Ghost = { entity: Entity; obstacle?: Entity }
type Occluder = {
  ghost: Ghost
  lastHit: number
  wasVisible?: boolean
  propagated?: boolean
  showing: boolean
}

export function setupArenaCameraOcclusion(resultFocus: () => Vector3 | undefined) {
  const mobile = isMobile()
  const obstacles = mobile
    ? new Map([...arenaObstacles].map(([src, fade]) => [mobileModel(src), fade]))
    : arenaObstacles
  const props = mobile ? new Set([...propFades.keys()].map(mobileModel)) : new Set(propFades.keys())
  const raycasters = sampleHeights.map(() => {
    const entity = engine.addEntity()
    Transform.create(entity)
    return entity
  })
  const pools = new Map<string, Ghost[]>()
  const occluders = new Map<Entity, Occluder>()
  const gatePose = new Map<Entity, string>()
  let clock = 0
  let sampleAt = 0
  let sentSample = 0
  let readSample = 0
  let prepared = false

  function makeGhost(src: string, parent: Entity): Ghost {
    const entity = engine.addEntity()
    Transform.create(entity, { parent })
    GltfContainer.create(entity, {
      src: mobileModel(src), visibleMeshesCollisionMask: ColliderLayer.CL_NONE, invisibleMeshesCollisionMask: ColliderLayer.CL_NONE
    })
    VisibilityComponent.create(entity, { visible: false })
    if (tintedFadeAssets.has(src)) {
      GltfNodeModifiers.create(entity, { modifiers: [{ path: '', castShadows: false }] })
    }
    const ghost: Ghost = { entity }
    const pool = pools.get(src) ?? []
    pool.push(ghost)
    pools.set(src, pool)
    return ghost
  }

  function mirrorAnimation(obstacle: Entity, ghost: Ghost) {
    const animation = Animator.getOrNull(obstacle)
    if (!animation) return
    const pose = JSON.stringify(animation.states)
    if (gatePose.get(ghost.entity) === pose) return
    gatePose.set(ghost.entity, pose)
    Animator.createOrReplace(ghost.entity, { states: animation.states.map(state => ({ ...state })) })
  }

  function prepareGhosts() {
    for (const [obstacle, model] of engine.getEntitiesWith(GltfContainer)) {
      if (props.has(model.src)) {
        // Include the rendered shape even when the prop has a separate physics collider.
        GltfContainer.getMutable(obstacle).visibleMeshesCollisionMask =
          (model.visibleMeshesCollisionMask ?? ColliderLayer.CL_NONE) | propCameraMask
      }
      const src = obstacles.get(model.src)
      if (mobile || !src || pools.has(src)) continue
      const ghost = makeGhost(src, obstacle)
      mirrorAnimation(obstacle, ghost)
    }
    prepared = true
  }

  function markOccluder(obstacle: Entity) {
    const existing = occluders.get(obstacle)
    if (existing) {
      existing.lastHit = clock
      return
    }
    const model = GltfContainer.getOrNull(obstacle)
    const fadedSrc = model && obstacles.get(model.src)
    if (!fadedSrc) return
    const prior = VisibilityComponent.getOrNull(obstacle)
    if (prior?.visible === false) return
    const ghost = pools.get(fadedSrc)?.find(item => item.obstacle === undefined) ?? makeGhost(fadedSrc, obstacle)
    ghost.obstacle = obstacle
    Transform.getMutable(ghost.entity).parent = obstacle
    mirrorAnimation(obstacle, ghost)
    occluders.set(obstacle, {
      ghost, lastHit: clock, wasVisible: prior?.visible, propagated: prior?.propagateToChildren, showing: false
    })
  }

  function updateOccluders(active: boolean) {
    for (const [obstacle, fade] of occluders) {
      if (!active || clock - fade.lastHit > restoreDelay || !GltfContainer.has(obstacle)) {
        if (fade.showing) {
          VisibilityComponent.getMutable(fade.ghost.entity).visible = false
          if (GltfContainer.has(obstacle)) {
            if (fade.wasVisible === undefined) VisibilityComponent.deleteFrom(obstacle)
            else VisibilityComponent.createOrReplace(obstacle, { visible: fade.wasVisible, propagateToChildren: fade.propagated })
          }
        }
        fade.ghost.obstacle = undefined
        occluders.delete(obstacle)
        continue
      }
      if (!fade.showing && GltfContainerLoadingState.getOrNull(fade.ghost.entity)?.currentState === LoadingState.FINISHED) {
        VisibilityComponent.createOrReplace(obstacle, { visible: false, propagateToChildren: fade.propagated })
        VisibilityComponent.getMutable(fade.ghost.entity).visible = true
        fade.showing = true
      }
    }
  }

  engine.addSystem(dt => {
    clock += dt
    const player = Transform.getOrNull(engine.PlayerEntity)
    const camera = Transform.getOrNull(engine.CameraEntity)
    if (!player || !camera) {
      updateOccluders(false)
      return
    }
    if (!prepared) prepareGhosts()
    // Keep the animated door copy warm and on the same Open/Close state, even while it is hidden.
    for (const [obstacle, model] of engine.getEntitiesWith(GltfContainer, Animator)) {
      const src = obstacles.get(model.src)
      const ghost = mobile ? occluders.get(obstacle)?.ghost : src ? pools.get(src)?.[0] : undefined
      if (ghost) mirrorAnimation(obstacle, ghost)
    }

    const cinematic = resultFocus()
    const subject = cinematic ?? player.position
    if (Vector3.distanceSquared(camera.position, subject) < 2.5 ** 2) {
      readSample = sentSample
      updateOccluders(false)
      return
    }
    if (readSample < sentSample) {
      const results = raycasters.map(ray => RaycastResult.getOrNull(ray))
      if (results.every(result => result?.timestamp === sentSample)) {
        for (const result of results) {
          for (const hit of result?.hits ?? []) {
            if (hit.entityId !== undefined) markOccluder(hit.entityId as Entity)
          }
        }
        readSample = sentSample
      }
    }
    updateOccluders(true)

    if (clock < sampleAt) return
    sampleAt = clock + (mobile ? mobileSampleInterval : sampleInterval)
    sentSample++
    for (let i = 0; i < raycasters.length; i++) {
      const entity = raycasters[i]
      const height = sampleHeights[i] - (cinematic ? 0.9 : 0)
      const position = Vector3.create(subject.x, subject.y + height, subject.z)
      Transform.getMutable(entity).position = position
      const maxDistance = Vector3.distance(position, camera.position)
      // Cast toward the camera from outside the fence so a camera inside a wall can still detect it.
      Raycast.createOrReplace(entity, {
        direction: { $case: 'globalTarget', globalTarget: { ...camera.position } },
        maxDistance: maxDistance + 0.04,
        queryType: RaycastQueryType.RQT_QUERY_ALL,
        continuous: false,
        collisionMask: ColliderLayer.CL_PHYSICS | ColliderLayer.CL_POINTER | propCameraMask,
        timestamp: sentSample
      })
    }
  }, 3, 'Arena camera occlusion')
}
