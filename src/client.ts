import {
  AvatarModifierArea, AvatarModifierType, engine, GltfContainer, GltfNodeModifiers, InputAction, LightSource,
  PlayerIdentityData, TouchScreenControls, Transform, VirtualCamera
} from '@dcl/sdk/ecs'
import { ArenaPlayerCamera } from '../assets/Scripts/ArenaPlayerCamera'
import { setupDesertSky } from './desertSky'
import { setupArenaCameraOcclusion } from './arenaCameraOcclusion'
import { Encounter } from './backfire/encounter'
import { setupEncounterHud } from './backfire/hud'
import { center, point } from './backfire/rules'
import { sceneBounds } from './sceneBounds'

const floodlightTower = 'assets/Models/Junkyard/Props/floodlight-tower-lit.glb'
const floodlightShafts = 'assets/Models/Junkyard/Props/floodlight-shafts-inward.glb'

function setupArenaLighting() {
  for (const [entity, model] of engine.getEntitiesWith(GltfContainer)) {
    // The transparent shaft meshes were compositing amber over the boss as the camera orbited.
    if (model.src === floodlightShafts) GltfContainer.deleteFrom(entity)
    else if (
      model.src === floodlightTower ||
      model.src === 'assets/Models/Junkyard/Arena Floor Wear Decals - On Stone.glb' ||
      model.src === 'assets/Models/Junkyard/BACKFIRE Floor Decal - On Stone.glb'
    ) {
      GltfNodeModifiers.createOrReplace(entity, { modifiers: [{ path: '', castShadows: false }] })
    }
  }

  for (const [entity, , transform] of engine.getEntitiesWith(LightSource, Transform)) {
    if (!transform.parent || GltfContainer.getOrNull(transform.parent)?.src !== floodlightTower) continue
    const light = LightSource.getMutable(entity)
    // Keep the warm light near the fence so it does not flood the boss in the center.
    light.intensity = 36000
    light.range = 22
  }
}

function setupSoloAvatarVisibility() {
  function hideOtherAvatars() {
    const localAddress = PlayerIdentityData.getOrNull(engine.PlayerEntity)?.address
    if (!localAddress) return

    // Cover the full parcel layout and keep the local avatar visible.
    const sceneArea = engine.addEntity()
    const size = point(sceneBounds.maxX - sceneBounds.minX, 256, sceneBounds.maxZ - sceneBounds.minZ)
    Transform.create(sceneArea, { position: point(center.x, 126, center.z), scale: size })
    AvatarModifierArea.create(sceneArea, {
      area: size,
      excludeIds: [localAddress],
      modifiers: [AvatarModifierType.AMT_HIDE_AVATARS]
    })
    engine.removeSystem(hideOtherAvatars)
  }

  engine.addSystem(hideOtherAvatars, 0, 'BACKFIRE solo avatar visibility')
}

export function startClient() {
  const dashButton = TouchScreenControls.getMutableOrNull(engine.RootEntity)?.touchInputs
    .find(button => button.inputAction === InputAction.IA_SECONDARY)
  if (dashButton) dashButton.hide = false

  setupDesertSky()
  setupSoloAvatarVisibility()

  setupArenaLighting()

  const nametagArea = engine.addEntity()
  const dimensions = point(60, 12, 60)
  Transform.create(nametagArea, { position: point(center.x, center.y + dimensions.y / 2, center.z), scale: dimensions })
  AvatarModifierArea.create(nametagArea, {
    area: dimensions,
    excludeIds: [],
    modifiers: [AvatarModifierType.AMT_HIDE_NAMETAGS]
  })

  const arenaCamera = engine.getEntityOrNullByName('Player Camera') ?? engine.addEntity()
  if (!VirtualCamera.has(arenaCamera)) {
    // Some preview builds omit the editor's script binding.
    const camera = new ArenaPlayerCamera('assets/Scripts/ArenaPlayerCamera.ts', arenaCamera)
    camera.start()
    engine.addSystem(dt => camera.update(dt), 0, 'BACKFIRE arena camera')
  }

  const game = new Encounter(arenaCamera)
  setupArenaCameraOcclusion(() => game.resultOcclusionFocus)
  setupEncounterHud(game)
  engine.addSystem(dt => game.update(dt), 5, 'BACKFIRE encounter')
}
