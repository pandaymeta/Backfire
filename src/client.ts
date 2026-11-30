import {
  AvatarModifierArea, AvatarModifierType, engine, GltfContainer, GltfNodeModifiers, InputAction, LightSource,
  PlayerIdentityData, TouchScreenControls, Transform, VirtualCamera, type Entity
} from '@dcl/sdk/ecs'
import { getPlatform, isMobile } from '@dcl/sdk/platform'
import { setupMobileArena, updateMobileControls } from './mobileArena'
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
  const size = point(sceneBounds.maxX - sceneBounds.minX, 256, sceneBounds.maxZ - sceneBounds.minZ)
  let area: Entity | undefined
  let refreshIn = 0

  // Use one zone. Leaving any overlapping modifier area can restore the avatar's visibility.
  engine.addSystem(dt => {
    refreshIn -= dt
    if (refreshIn > 0) return
    const localAddress = PlayerIdentityData.getOrNull(engine.PlayerEntity)?.address
    if (!localAddress) return
    if (area === undefined) {
      area = engine.addEntity()
      Transform.create(area, { position: point(center.x, size.y / 2, center.z), scale: size })
    }
    // Reapply for avatars whose profile was still loading when they entered the zone.
    AvatarModifierArea.createOrReplace(area, {
      area: size,
      excludeIds: [localAddress.toLowerCase()],
      modifiers: [AvatarModifierType.AMT_HIDE_AVATARS]
    })
    refreshIn = 1
  }, 0, 'BACKFIRE solo avatar visibility')
}

export function startClient() {
  let waited = 0
  function startWhenPlatformIsKnown(dt: number) {
    waited += dt
    if (getPlatform() === null && waited < 1) return
    engine.removeSystem(startWhenPlatformIsKnown)
    startArena()
  }
  if (getPlatform() === null) engine.addSystem(startWhenPlatformIsKnown, 0, 'BACKFIRE platform setup')
  else startArena()
}

function startArena() {
  const dashButton = TouchScreenControls.getMutableOrNull(engine.RootEntity)?.touchInputs
    .find(button => button.inputAction === InputAction.IA_SECONDARY)
  if (dashButton) dashButton.hide = false

  setupDesertSky()
  setupSoloAvatarVisibility()

  setupArenaLighting()
  if (isMobile()) setupMobileArena()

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
  if (isMobile()) {
    const updateControls = updateMobileControls(game)
    updateControls()
    engine.addSystem(updateControls, 6, 'BACKFIRE touch controls')
  }
}
