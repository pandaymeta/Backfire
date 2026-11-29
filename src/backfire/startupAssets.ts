import {
  AssetLoad, assetLoadLoadingStateSystem, engine, Entity, GltfContainer, GltfContainerLoadingState, LoadingState
} from '@dcl/sdk/ecs'
import { isMobile } from '@dcl/sdk/platform'
import { mobileModel } from '../mobileModels'
import { arenaCameraFadeAsset } from '../arenaCameraOcclusion'
import { playerWeaponAssets } from '../playerWeapons'
import { arenaAudioAssets } from './audio'
import { cryoAtlasPath, cryoWashPath } from './cryo'
import { pickupModelAssets } from './pickupVisual'
import { hudImagePaths, hudImages, hudWeaponRenders, mobileTitleTexture, victoryStarTexturePath } from './hudAssets'
import { groundWarningImages, healthHeartImages } from './fx'
import { wardenArmorAssets, wardenTextureAssets } from './warden'

const maxAssetWait = 18
const imageAttemptSeconds = 7
const batchSize = 32
const mobileBatchSize = 4
const mobileBatchSeconds = 10
const imagePaths = [...new Set([
  ...hudImagePaths, ...healthHeartImages, ...groundWarningImages, cryoAtlasPath, cryoWashPath
])]
const mobileStartupImages = [hudImages.logo, hudImages.loadingBar, mobileTitleTexture]
const mobileCombatImages = [
  hudImages.dustWind, hudImages.dustGlints, ...Object.values(hudWeaponRenders), hudImages.cardEffects, hudImages.pickerBanner,
  ...healthHeartImages, ...groundWarningImages,
  hudImages.speedBoost, cryoAtlasPath, cryoWashPath
]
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

type AssetRequest = { entity: Entity; waiting: Set<string>; deadline: number }

export class StartupAssets {
  private readonly mobile = isMobile()
  private readonly images = this.mobile ? mobileStartupImages : imagePaths
  private readonly pendingImages = new Map(
    [...this.images, ...(this.mobile ? mobileCombatImages : [])].map(path => [imageKey(path), path])
  )
  private imageRequest?: AssetRequest & { assets: string[] }
  private mobileWarmup?: AssetRequest
  private mobileQueue: string[] = []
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

  private get openingImagesRemaining() {
    return this.mobile ? this.images.filter(path => !this.imageReady(path)).length : this.pendingImages.size
  }

  get done() { return this.arenaDone && (this.openingImagesRemaining === 0 || this.elapsed >= maxAssetWait) }

  get progress() {
    if (this.done) return 1
    const remaining = (this.arenaDone ? 0 : this.models.size) + this.openingImagesRemaining
    return this.total === 0 ? 0 : 1 - remaining / this.total
  }

  private requestImages() {
    const paths = this.mobile && !this.arenaDone ? this.images : this.pendingImages.values()
    const assets = Array.from(paths).filter(path => !this.imageReady(path)).slice(0, this.mobile ? mobileBatchSize : undefined)
    if (!assets.length) return
    const entity = engine.addEntity()
    const request = {
      entity, assets, waiting: new Set(assets.map(imageKey)), deadline: this.elapsed + imageAttemptSeconds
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
    const failed = request.assets.filter(path => !this.imageReady(path))
    if (failed.length) {
      if (this.mobile) {
        // Other HUD and gameplay art can still load if a single texture fails.
        for (const path of failed) {
          const key = imageKey(path)
          this.pendingImages.delete(key)
          this.pendingImages.set(key, path)
        }
      }
      this.retryAt = this.elapsed + Math.min(12, 2 ** Math.min(this.attempts - 1, 4))
      if (this.attempts === 2) console.log('[BACKFIRE] Retrying images: ' + failed.join(', '))
    } else {
      this.attempts = 0
      if (!this.pendingImages.size) console.log('[BACKFIRE] HUD and combat images ready')
    }
  }

  private start() {
    const assets = new Set(this.mobile ? [
      ...wardenArmorAssets(), ...playerWeaponAssets()
    ] : [
      ...wardenArmorAssets(), ...wardenTextureAssets, ...playerWeaponAssets(), ...pickupModelAssets,
      ...combatAssets, ...arenaAudioAssets, victoryStarTexturePath
    ])
    const runningModels = new Set<string>()
    for (const [entity, model] of engine.getEntitiesWith(GltfContainer)) {
      this.models.set(entity, model.src)
      runningModels.add(model.src)
      const faded = this.mobile ? undefined : arenaCameraFadeAsset(model.src)
      if (faded) assets.add(faded)
    }
    // Placed models already have a load in progress. Track their renderers instead of requesting them twice.
    const queued = Array.from(new Set(Array.from(assets, mobileModel))).filter(asset => !runningModels.has(asset))
    this.total = this.models.size + this.images.length
    if (this.mobile) {
      // Leave later-round effects and sounds to their normal on-demand loaders.
      this.mobileQueue = queued
      return
    }
    for (const path of queued) this.pending.add(path)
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

  private updateMobileWarmup() {
    const request = this.mobileWarmup
    if (request) {
      if (request.waiting.size && this.elapsed < request.deadline) return
      assetLoadLoadingStateSystem.removeAssetLoadLoadingStateEntity(request.entity)
      engine.removeEntity(request.entity)
      this.mobileWarmup = undefined
      // Slow or stalled downloads already occupy the loader. Let actual use
      // drive the rest of the requests instead of expanding the backlog.
      if (request.waiting.size) this.mobileQueue.length = 0
      return
    }
    if (!this.mobileQueue.length || !this.done || this.pendingImages.size > 0 || this.imageRequest) return
    const assets = this.mobileQueue.splice(0, mobileBatchSize)
    const entity = engine.addEntity()
    const warmup = { entity, waiting: new Set(assets.map(imageKey)), deadline: this.elapsed + mobileBatchSeconds }
    this.mobileWarmup = warmup
    assetLoadLoadingStateSystem.registerAssetLoadLoadingStateEntity(entity, ({ asset, currentState }) => {
      if (finished(currentState)) warmup.waiting.delete(imageKey(asset))
    })
    AssetLoad.create(entity, { assets })
  }

  update(dt: number) {
    if (this.total === 0) {
      this.requestImages()
      this.start()
    }
    this.elapsed += dt
    // Serialize the optional downloads and retries on mobile.
    if (!this.mobileWarmup) this.updateImages()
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
        if (this.mobile && this.models.size) {
          console.log('[BACKFIRE] Still loading: ' + [...new Set(this.models.values())].join(', '))
        }
      }
    }
    if (this.mobile) {
      this.updateMobileWarmup()
      return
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
