import { isMobile } from '@dcl/sdk/platform'

// The mobile client cannot decode source Draco meshes during preview.
// These copies use the same textures, nodes and animation clips as their originals.
const mobileModels = new Set([
  'assets/Backfire/Coin/Gear Coin.glb',
  'assets/Backfire/Fx/Pickup Glow Ring.glb',
  'assets/Backfire/Fx/cryo-cube.glb',
  'assets/Backfire/Fx/shotgun-missile.glb',
  'assets/Backfire/Pickups/Cryocannon Vial.glb',
  'assets/Backfire/Pickups/Flameburst Vial.glb',
  'assets/Backfire/Pickups/Repair Heart Ruby.glb',
  'assets/Backfire/Pickups/Rocket Shotgun Vial.glb',
  'assets/Backfire/Pickups/Speed Boost Neon.glb',
  'assets/Backfire/Pickups/Volt Rifle Vial.glb',
  'assets/Models/Junkyard/Arena Fence Matte - Camera Fade.glb',
  'assets/Models/Junkyard/Arena Fence Matte.glb',
  'assets/Models/Junkyard/Arena Ring Plate - 22_5deg.glb',
  'assets/Models/Junkyard/Boss Gate Workshop - Flag Wind - Camera Fade.glb',
  'assets/Models/Junkyard/Boss Gate Workshop - Flag Wind.glb',
  'assets/Models/Junkyard/Player Gate Animated Matte - Lit Bulb - Camera Fade.glb',
  'assets/Models/Junkyard/Player Gate Animated Matte - Lit Bulb.glb',
  'assets/Models/Junkyard/Props/concrete-road-barrier-camera-fade.glb',
  'assets/Models/Junkyard/Props/concrete-road-barrier.glb',
  'assets/Models/Junkyard/Props/floodlight-tower-camera-fade-muted.glb',
  'assets/Models/Junkyard/Props/floodlight-tower-lit.glb',
  'assets/Models/Junkyard/Props/industrial-crane-camera-fade.glb',
  'assets/Models/Junkyard/Props/industrial-crane.glb',
  'assets/Models/Junkyard/Props/red-fuel-barrel-camera-fade.glb',
  'assets/Models/Junkyard/Props/red-fuel-barrel.glb',
  'assets/Models/Junkyard/Props/red-road-barrier-camera-fade.glb',
  'assets/Models/Junkyard/Props/red-road-barrier.glb',
  'assets/Models/Junkyard/Props/stacked-tires-camera-fade.glb',
  'assets/Models/Junkyard/Props/stacked-tires.glb',
  'assets/Models/Junkyard/Props/wooden-barricade-camera-fade.glb',
  'assets/Models/Junkyard/Props/wooden-barricade.glb',
  'assets/Models/Junkyard/Props/wooden-crate-camera-fade.glb',
  'assets/Models/Junkyard/Props/wooden-crate.glb',
  'assets/Models/Junkyard/arena-ring-plate-camera-fade.glb',
  'assets/Models/PlayerWeapons/BACKFIRE - Flamethrower.glb',
  'assets/Models/PlayerWeapons/BACKFIRE - Ice Blaster.glb',
  'assets/Models/PlayerWeapons/BACKFIRE - Rocket Launcher.glb',
  'assets/Models/PlayerWeapons/BACKFIRE - Tesla Blaster.glb',
])

const grassPaths = new Map([
  ['assets/asset-packs/shore_grass/shore_grass/shore-grass-camera-fade.glb',
    'assets/Models/Junkyard/Props/Mobile Grass/shore-grass-camera-fade-mobile.glb'],
  ['assets/asset-packs/shore_grass/shore_grass/shore_grass.glb',
    'assets/Models/Junkyard/Props/Mobile Grass/shore_grass-mobile.glb']
])

export function mobileModel(src: string) {
  if (!isMobile()) return src
  return grassPaths.get(src) ?? (mobileModels.has(src) ? src.replace(/\.glb$/, '-mobile.glb') : src)
}
