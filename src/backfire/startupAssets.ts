import {
  AssetLoad, assetLoadLoadingStateSystem, engine, Entity, GltfContainer, GltfContainerLoadingState, LoadingState
} from '@dcl/sdk/ecs'
import { arenaCameraFadeAsset } from '../arenaCameraOcclusion'
import { playerWeaponAssets } from '../playerWeapons'
import { arenaAudioAssets } from './audio'
import { cryoAtlasPath, cryoWashPath } from './cryo'
import { pickupModelAssets } from './pickupVisual'
import { hudImagePaths } from './hudAssets'
import { groundWarningImages, healthHeartImages } from './fx'
import { wardenArmorAssets, wardenTextureAssets } from './warden'

const maxAssetWait = 18
const imageAttemptSeconds = 7
const batchSize = 32
const imagePaths = [...new Set([
  ...hudImagePaths, ...healthHeartImages, ...groundWarningImages, cryoAtlasPath, cryoWashPath
])]
const imageKey = (path: string) => path.replace(/\\/g, '/').toLowerCase()
const backfire = 'assets/Backfire/'
const combatAssets = [
  ...[
    'coin', 'glow', 'missile-blast', 'missile-fire',
    'missile-smoke', 'flameburst', 'pickup-ring-glow', 'pickup-star',
    'sand-drift', 'sand-grains',
    'gate-flames', 'gate-lamp-beam'
  ].map(name => 'Fx/' + name + '.png'),
  ...['cryo-bloom', 'cryo-bolt', 'cryo-cube', 'shotgun-missile', 'volt-arc'].map(name => 'Fx/' + name + '.glb')
].map(path => backfire + path)

function finished(state: LoadingState | undefined) {
  return state === LoadingState.FINISHED || state === LoadingState.FINISHED_WITH_ERROR || state === LoadingState.NOT_FOUND
}

type ImageRequest = { entity: Entity; waiting: Set<string>; deadline: number }

export class StartupAssets {
  private readonly pendingImages = new Map(imagePaths.map(path => [imageKey(path), path]))
  private imageRequest?: ImageRequest
  private retryAt = 0
  private attempts = 0
  private arenaDone = false
  private warmupDone = false
  private readonly models = new Map<Entity, string>()
  private readonly pending = new Set<string>()
  private readonly batches: Entity[] = []
  private readonly failed = new Set<string>()
  private total = 0
  private elapsed = 0
  private nextModelCheck = 0
  imageReady(path: string) { return !this.pendingImages.has(imageKey(path)) }

  get retryingImages() { return this.attempts > 1 && this.pendingImages.size > 0 }

  get done() { return this.arenaDone && (this.pendingImages.size === 0 || this.elapsed >= maxAssetWait) }

  get progress() {
    if (this.done) return 1
    const remaining = (this.arenaDone ? 0 : this.models.size) + this.pendingImages.size
    return this.total === 0 ? 0 : 1 - remaining / this.total
  }

  private requestImages() {
    const assets = [...this.pendingImages.values()]
    const entity = engine.addEntity()
    const request: ImageRequest = {
      entity, waiting: new Set(this.pendingImages.keys()), deadline: this.elapsed + imageAttemptSeconds
    }
    this.imageRequest = request
    this.attempts++
    assetLoadLoadingStateSystem.registerAssetLoadLoadingStateEntity(entity, ({ asset, currentState }) => {
      if (this.imageRequest !== request || !finished(currentState)) return
      const key = imageKey(asset)
      request.waiting.delete(key)
      if (currentState === LoadingState.FINISHED) this.pendingImages.delete(key)
    })
    AssetLoad.create(entity, { assets })
  }

  private updateImages() {
    const request = this.imageRequest
    if (!request) {
      if (this.pendingImages.size > 0 && this.elapsed >= this.retryAt) this.requestImages()
      return
    }
    if (request.waiting.size > 0 && this.elapsed < request.deadline) return
    assetLoadLoadingStateSystem.removeAssetLoadLoadingStateEntity(request.entity)
    engine.removeEntity(request.entity)
    this.imageRequest = undefined
    if (this.pendingImages.size === 0) {
      console.log('[BACKFIRE] HUD and combat images ready (' + imagePaths.length + '/' + imagePaths.length + ')')
    } else {
      this.retryAt = this.elapsed + Math.min(12, 2 ** Math.min(this.attempts - 1, 4))
      if (this.attempts === 2) console.log('[BACKFIRE] Retrying images: ' + [...this.pendingImages.values()].join(', '))
    }
  }

  private start() {
    const assets = new Set([
      ...wardenArmorAssets, ...wardenTextureAssets, ...playerWeaponAssets, ...pickupModelAssets, ...combatAssets, ...arenaAudioAssets
    ])
    const runningModels = new Set<string>()
    for (const [entity, model] of engine.getEntitiesWith(GltfContainer)) {
      this.models.set(entity, model.src)
      runningModels.add(model.src)
      const faded = arenaCameraFadeAsset(model.src)
      if (faded) assets.add(faded)
    }
    // Placed models already have a load in progress. Track their renderers instead of requesting them twice.
    const queued = Array.from(assets).filter(asset => !runningModels.has(asset))
    for (const path of queued) this.pending.add(path)
    this.total = this.models.size + imagePaths.length
    for (let i = 0; i < queued.length; i += batchSize) {
      const batch = engine.addEntity()
      this.batches.push(batch)
      assetLoadLoadingStateSystem.registerAssetLoadLoadingStateEntity(batch, ({ asset, currentState }) => {
        if (!finished(currentState)) return
        if (this.pending.delete(asset) && currentState !== LoadingState.FINISHED) this.failed.add(asset)
      })
      AssetLoad.create(batch, { assets: queued.slice(i, i + batchSize) })
    }
  }

  update(dt: number) {
    if (this.total === 0) {
      this.requestImages()
      this.start()
    }
    this.elapsed += dt
    this.updateImages()
    if (!this.arenaDone && this.elapsed >= this.nextModelCheck) {
      this.nextModelCheck = this.elapsed + 0.10
      for (const [entity, path] of this.models) {
        const state = GltfContainerLoadingState.getOrNull(entity)?.currentState
        if (finished(state) || !GltfContainer.has(entity)) {
          this.models.delete(entity)
          if (state !== undefined && state !== LoadingState.FINISHED) this.failed.add(path)
        }
      }
      if (!this.models.size || this.elapsed >= maxAssetWait) {
        this.arenaDone = true
        console.log('[BACKFIRE] Opening arena preload finished in ' + this.elapsed.toFixed(2) +
          's. Placed models pending: ' + this.models.size)
      }
    }
    // Weapons, later-phase audio and effects keep warming up after the player can continue.
    if (this.warmupDone || !this.arenaDone || (this.pending.size && this.elapsed < maxAssetWait)) return
    this.warmupDone = true
    for (const batch of this.batches) {
      assetLoadLoadingStateSystem.removeAssetLoadLoadingStateEntity(batch)
      engine.removeEntity(batch)
    }
    if (this.failed.size) console.log('[BACKFIRE] Asset preload reported errors: ' + [...this.failed].join(', '))
    if (this.pending.size) console.log('[BACKFIRE] Optional preloads still pending: ' + this.pending.size)
  }
}
