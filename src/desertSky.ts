import { engine, EnvironmentFog, Skybox, SkyboxTime, Sun } from '@dcl/sdk/ecs'
import { Color4, Vector3 } from '@dcl/sdk/math'
import { isMobile } from '@dcl/sdk/platform'

function constantColor(r: number, g: number, b: number) {
  return { keys: [{ time: 0, color: Color4.create(r, g, b, 1) }] }
}

export function setupDesertSky() {
  const root = engine.RootEntity
  // Mobile uses the Explorer's daylight for lighting the arena. Set it later to soften the fill.
  const skyTime = isMobile() ? 17 * 3600 + 38 * 60 : 16 * 3600
  SkyboxTime.createOrReplace(root, { fixedTime: skyTime })
  Skybox.createOrReplace(root, {
    skyColors: {
      zenith: constantColor(0.48, 0.33, 0.19),
      horizon: constantColor(1, 0.65, 0.28),
      nadir: constantColor(0.42, 0.28, 0.19),
      rim: constantColor(1.12, 0.74, 0.34)
    },
    clouds: { opacity: 0.12, speed: 0.013, color: constantColor(0.76, 0.54, 0.32) },
    stars: { brightness: 0 }
  })
  Sun.createOrReplace(root, {
    color: constantColor(1, 0.85, 0.66),
    direction: Vector3.create(0.74, -0.53, 0.4),
    intensity: 0.92,
    visible: true
  })
  // Leave atmospheric haze beyond the arena and keep nearby armor and warning circles readable.
  EnvironmentFog.createOrReplace(root, { color: constantColor(0.88, 0.57, 0.29), density: 0.002 })
}
