import { mobileModel } from '../mobileModels'
import { ColliderLayer, engine, Entity, GltfContainer, GltfNodeModifiers, Material, MaterialTransparencyMode, MeshRenderer, Transform, VisibilityComponent } from '@dcl/sdk/ecs'
import { Color3, Color4, Quaternion, Vector3 } from '@dcl/sdk/math'
import { arenaFloorY, clamp01, cryoFreezeSeconds, distanceXZ, point, Point, projectilePoint, Side } from './rules'

import type { WardenMotion, WreckageSite } from './wardenMotion'

type Mesh = 'bolt' | 'bloom' | 'cube' | 'splash' | 'stream' | 'wash'
type Rig = Pick<WardenMotion, 'frame' | 'socket'>
export type CryoFlight = { from: Point; to: Point; duration: number; side?: Side }
export type CryoImpact = 'miss' | 'bloom' | 'body' | 'freeze'
type WaterStream = {
  id: number; pieces: Entity[]; flight: CryoFlight; from: Point; age: number; frame: number
  ultimate: boolean; cast?: number; landed?: { at: Point; age: number }
}
type Splash = {
  entity: Entity; at: Point; size: number; age: number; duration: number; frame: number; cast?: number
  area?: { radius: number; wash?: Entity }
}
type Shell = { entity: Entity; floor: Point; center?: Point; yaw?: Quaternion; age: number; cast?: number }
type Chip = { entity: Entity; mesh: 'bolt' | 'bloom'; at: Point; velocity: Point; size: number; life: number; age: number; cast?: number }

const streamSegments = 9
const streamDrainSeconds = 0.11
const waterFrames = 8
const artSize = 512
const up = Vector3.Up()
export const cryoAtlasPath = 'assets/Backfire/Fx/cryo-burst.png'
export const cryoWashPath = 'assets/Backfire/Fx/disk.png'
const washTexture = Material.Texture.Common({ src: cryoWashPath })
// At its peak the visible splash reaches about 60 pixels from its contact point in the 127-pixel UV span.
const splashArtRadius = 60 / 127

// Slightly overlap adjacent slices so the water stays joined around the bends.
const streamSlices = Array.from({ length: streamSegments }, (_, i) => ({
  start: clamp01((i - 0.19) / streamSegments),
  end: clamp01((i + 1.19) / streamSegments)
}))

// Eight 256×64 frames fill the top half of the atlas. The jet runs along the quad's local Y axis.
const streamUVs = Array.from({ length: waterFrames }, (_, frame) => streamSlices.map(({ start, end }) => {
  const x = frame % 2 * 256 + 0.5
  const left = (x + 255 * start) / artSize, right = (x + 255 * end) / artSize
  const top = 1 - (Math.floor(frame / 2) * 64 + 0.5) / artSize, bottom = top - 63 / artSize
  return [left, bottom, right, bottom, right, top, left, top, left, top, right, top, right, bottom, left, bottom]
}))

const splashUVs = Array.from({ length: waterFrames }, (_, frame) => {
  const left = (frame % 4 * 128 + 0.5) / artSize, right = left + 127 / artSize
  const top = 1 - (256 + Math.floor(frame / 4) * 128 + 0.5) / artSize, bottom = top - 127 / artSize
  return [left, bottom, left, top, right, top, right, bottom, right, bottom, right, top, left, top, left, bottom]
})
// The restored cube is one metre per side with its pivot at the base.
const shellSize = point(8.8, 8.45, 8)
const shellOffset = point(0, 0, -0.85)
const playerCubeSize = point(1.42, 1.9, 1.4)

// Release shards from the cube faces when the freeze wears off.
const cubeFractures = [
  point(-0.38, 0.30, 0.50), point(0.27, 0.64, 0.50),
  point(0.50, 0.43, 0.18), point(0.35, 0.80, -0.50),
  point(-0.50, 0.48, 0.14), point(-0.43, 0.34, -0.50),
  point(-0.50, 0.82, -0.19), point(0.17, 0.22, -0.50)
]

const upToForward = Quaternion.fromEulerDegrees(90, 0, 0)
const iceMeshPath = 'assets/Backfire/Fx/cryo-'

function alignShard(direction: Point) {
  return Quaternion.multiply(Quaternion.lookRotation(direction, Math.abs(direction.y) > 0.96 ? Vector3.Right() : Vector3.Up()), upToForward)
}

function jetWidth(stream: WaterStream, to: Point) {
  return Math.min(3.1, 1.38 + distanceXZ(stream.from, to) * 0.1)
    * (stream.ultimate ? 1.46 : 1) * (stream.cast === undefined ? 1 : 1.18)
}

export class CryoFX {
  private streams: WaterStream[] = []
  private splashes: Splash[] = []
  private shell?: Shell
  private playerCube?: Entity
  private wreckageIce?: Entity[]
  private chips: Chip[] = []
  private spare: Record<Mesh, Entity[]> = { bolt: [], bloom: [], cube: [], splash: [], stream: [], wash: [] }
  private waterWarmed = false
  private washWarmed = false

  constructor(private readonly shatter: (at: Point, cast?: number) => void,
    private readonly imageReady: (path: string) => boolean) {
    for (const mesh of ['bolt', 'bloom', 'cube'] as const) this.release(mesh, this.take(mesh))
  }

  private take(mesh: Mesh) {
    let entity = this.spare[mesh].pop()
    if (entity === undefined) {
      entity = engine.addEntity()
      Transform.create(entity)
      if (mesh === 'stream' || mesh === 'splash') {
        MeshRenderer.setPlane(entity, mesh === 'stream' ? streamUVs[0][0] : splashUVs[0])
        const texture = Material.Texture.Common({ src: cryoAtlasPath })
        Material.setPbrMaterial(entity, { texture, emissiveTexture: texture, emissiveColor: Color3.create(1, 1, 1),
          emissiveIntensity: 0.85, metallic: 0, roughness: 1, specularIntensity: 0, castShadows: false,
          transparencyMode: mesh === 'stream' ? MaterialTransparencyMode.MTM_ALPHA_TEST : MaterialTransparencyMode.MTM_ALPHA_BLEND,
          alphaTest: mesh === 'stream' ? 0.42 : undefined })
      } else if (mesh === 'wash') {
        MeshRenderer.setPlane(entity)
        this.paintWash(entity, 0)
      }
      else {
        const src = mobileModel(iceMeshPath + mesh + '.glb')
        GltfContainer.create(entity, { src,
          visibleMeshesCollisionMask: ColliderLayer.CL_NONE, invisibleMeshesCollisionMask: ColliderLayer.CL_NONE })
        GltfNodeModifiers.create(entity, { modifiers: [{ path: '', castShadows: false }] })
      }
      VisibilityComponent.create(entity)
    }
    VisibilityComponent.getMutable(entity).visible = mesh === 'bolt' || mesh === 'bloom' || mesh === 'cube'
    return entity
  }

  private release(mesh: Mesh, entity: Entity) {
    VisibilityComponent.getMutable(entity).visible = false
    this.spare[mesh].push(entity)
  }

  launch(id: number, flight: CryoFlight, ultimate: boolean, cast?: number) {
    if (!this.waterWarmed) return
    const pieces = Array.from({ length: streamSegments }, () => this.take('stream'))
    this.streams.push({ id, pieces, flight, from: flight.from, ultimate, cast, age: 0, frame: -1 })
  }

  private releaseStream(stream: WaterStream) {
    for (const entity of stream.pieces) this.release('stream', entity)
  }

  private drawStream(stream: WaterStream, camera: Point) {
    const { flight, from, landed } = stream
    const to = landed?.at ?? flight.to
    const tail = landed ? clamp01(landed.age / streamDrainSeconds) : 0
    const front = landed ? 1 : Math.max(0.025, clamp01(stream.age / flight.duration))
    // The atlas tapers the width across the entire arc, including while the front advances.
    const width = jetWidth(stream, to) * (0.58 + 0.42 * front) * (1 - 0.53 * tail)
    const tipFlare = stream.cast === undefined ? 0 : stream.ultimate ? 0.44 : 0.32
    const frame = Math.floor(stream.age * 28) % waterFrames

    for (const [i, entity] of stream.pieces.entries()) {
      const { start, end } = streamSlices[i]
      const a = projectilePoint(from, to, tail + (front - tail) * start)
      const b = projectilePoint(from, to, tail + (front - tail) * end)
      const span = Vector3.subtract(b, a)
      const length = Vector3.length(span)
      const tr = Transform.getMutable(entity)
      if (frame !== stream.frame) MeshRenderer.setPlane(entity, streamUVs[frame][i])
      if (length < 0.001) {
        tr.scale = Vector3.Zero()
        continue
      }

      const axis = Vector3.scale(span, 1 / length)
      const center = Vector3.lerp(a, b, 0.5)
      let side = Vector3.cross(axis, Vector3.subtract(camera, center))
      if (Vector3.lengthSquared(side) < 0.0001) {
        side = Vector3.cross(axis, Math.abs(axis.y) > 0.9 ? Vector3.Right() : up)
      }

      tr.position = center
      tr.rotation = Quaternion.lookRotation(Vector3.cross(side, axis), axis)
      tr.scale = point(width * (1 + tipFlare * (front * end) ** 2), length, 1)
      VisibilityComponent.getMutable(entity).visible = true
    }
    stream.frame = frame
  }

  private chip(at: Point, velocity: Point, heading: Point, size: number, life: number, cast?: number, mesh: 'bolt' | 'bloom' = 'bolt') {
    const entity = this.take(mesh)
    const tr = Transform.getMutable(entity)
    tr.position = at
    tr.rotation = alignShard(heading)
    tr.scale = point(size, size, size)
    this.chips.push({ entity, mesh, at, velocity, size, life, age: 0, cast })
  }

  drawWreckage(sites: readonly WreckageSite[], strength: number) {
    this.wreckageIce ??= sites.map(() => this.take('bloom'))
    for (const [i, crystal] of this.wreckageIce.entries()) {
      const { at, size } = sites[i]
      const tr = Transform.getMutable(crystal)
      const scale = size * 0.86 * strength
      tr.position = Vector3.add(at, point(0, size * 0.14, 0))
      tr.rotation = Quaternion.fromEulerDegrees(i % 2 ? 12 : -12, i * 51, 0)
      tr.scale = point(scale, scale, scale)
    }
  }

  hideWreckage() {
    for (const crystal of this.wreckageIce ?? []) this.release('bloom', crystal)
    this.wreckageIce = undefined
  }

  private breakIce(at: Point, size: number, cast?: number) {
    for (let i = 0; i < 4; i++) {
      const a = i * 2.40 + at.x
      const velocity = point(Math.cos(a) * size * 1.7, size * (1.2 + i % 2), Math.sin(a) * size * 1.7)
      this.chip(at, velocity, Vector3.normalize(velocity), size * (0.13 + i * 0.015), 0.30, cast)
    }
  }

  impact(id: number, at: Point, mode: CryoImpact, cast?: number, impactPoint?: Point, areaRadius?: number) {
    const stream = this.streams.find(s => s.id === id)
    const freeze = mode === 'freeze'
    const contact = impactPoint ?? (freeze ? stream?.flight.to ?? Vector3.add(at, point(0, 6.4, 0)) : at)
    if (stream) stream.landed = { at: contact, age: 0 }

    // The jet keeps its own tip as it drains. Only the detached drops get a new sprite.
    if (this.waterWarmed) {
      const waterWidth = stream ? jetWidth(stream, contact) : 2
      const entity = this.take('splash')
      const area = mode === 'bloom' && areaRadius !== undefined
        ? { radius: areaRadius, wash: this.washWarmed ? this.take('wash') : undefined } : undefined
      const splashScale = stream?.ultimate && cast !== undefined ? 2.3 : 2.8
      const size = area ? area.radius / splashArtRadius : waterWidth * splashScale
      this.splashes.push({ entity, at: contact, size, frame: -1, age: 0,
        duration: stream?.ultimate ? 0.34 : 0.28, cast, area })
    } else {
      this.chip(contact, point(0, 2.4, 0), up, 1.45, 0.30, cast, 'bloom')
    }
    if (freeze) {
      if (this.shell) this.release('cube', this.shell.entity)
      const cube = this.take('cube')
      const tr = Transform.getMutable(cube)
      tr.position = at
      tr.scale = point(0, 0, 0)
      this.shell = { entity: cube, floor: at, age: 0, cast }
    }
  }

  private releaseSplash(splash: Splash) {
    this.release('splash', splash.entity)
    if (splash.area?.wash !== undefined) this.release('wash', splash.area.wash)
  }

  private drawWash(area: NonNullable<Splash['area']>, at: Point, frame: number, rotation: Quaternion) {
    const wash = area.wash
    if (wash === undefined) return
    const tr = Transform.getMutable(wash)
    const diameter = area.radius * 2 * Math.min(1, 0.32 + frame * 0.23)
    tr.position = Vector3.add(at, point(0, 0.06, 0))
    tr.rotation = rotation
    tr.scale = point(diameter, diameter, 1)
    const alpha = 0.84 * (1 - clamp01((frame - 3) / 4))
    this.paintWash(wash, alpha)
    VisibilityComponent.getMutable(wash).visible = true
  }

  private paintWash(wash: Entity, alpha: number) {
    Material.setPbrMaterial(wash, {
      texture: washTexture, albedoColor: Color4.create(0.12, 0.67, 0.92, alpha),
      emissiveTexture: washTexture, emissiveColor: Color3.create(0.08, 0.40, 0.56),
      emissiveIntensity: 0.4, roughness: 1, metallic: 0, specularIntensity: 0, castShadows: false,
      transparencyMode: MaterialTransparencyMode.MTM_ALPHA_BLEND
    })
  }

  private updateShell(dt: number, rig?: Rig) {
    const s = this.shell
    if (!s) return
    if (!s.center) {
      s.yaw = rig?.frame().rotation ?? Quaternion.Identity()
      s.center = Vector3.add(s.floor, Vector3.rotate(shellOffset, s.yaw))
    }
    s.age += dt
    if (s.age >= cryoFreezeSeconds) {
      this.release('cube', s.entity)
      this.shell = undefined
      this.shatter(s.center, s.cast)
      for (let i = 0; i < cubeFractures.length; i++) {
        const face = cubeFractures[i]
        const local = point(face.x * shellSize.x, face.y * shellSize.y, face.z * shellSize.z)
        const at = Vector3.add(s.center, Vector3.rotate(local, s.yaw!))
        const outward = Vector3.normalize(point(face.x, 0, face.z))
        const velocity = Vector3.rotate(point(outward.x * 5.2, 2.3 + i % 3, outward.z * 5.2), s.yaw!)
        this.chip(at, velocity, Vector3.normalize(velocity), 0.62 + i % 3 * 0.16, 0.37 + i % 2 * 0.07,
          s.cast, i % 3 === 0 ? 'bloom' : 'bolt')
      }
      return
    }
    const grow = 1 - (1 - clamp01(s.age / 0.13)) ** 3
    const tr = Transform.getMutable(s.entity)
    tr.rotation = s.yaw!
    tr.position = s.center
    tr.scale = point(shellSize.x * (0.76 + 0.24 * grow), shellSize.y * grow, shellSize.z * (0.76 + 0.24 * grow))
  }

  setPlayerFreeze(remaining: number, avatar: Point, duration = cryoFreezeSeconds) {
    if (remaining <= 0) {
      if (this.playerCube !== undefined) {
        this.release('cube', this.playerCube)
        this.playerCube = undefined
        this.breakIce(Vector3.add(avatar, point(0, 0.85, 0)), 1.35)
        this.shatter(avatar)
      }
      return
    }
    this.playerCube ??= this.take('cube')
    const tr = Transform.getMutable(this.playerCube)
    const grow = 0.35 + 0.65 * clamp01((duration - remaining) / 0.12)
    tr.position = avatar
    tr.rotation = Quaternion.Identity()
    tr.scale = point(playerCubeSize.x, playerCubeSize.y * grow, playerCubeSize.z)
  }

  private updateSplashes(dt: number, camera: Point) {
    if (!this.splashes.length) return
    const view = Transform.getOrNull(engine.CameraEntity)?.rotation ?? Quaternion.lookRotation(Vector3.subtract(this.splashes[0].at, camera))
    const screenUp = Vector3.rotate(up, view)
    const flatUp = point(screenUp.x, 0, screenUp.z)
    const floorUp = Vector3.lengthSquared(flatUp) > 0.0001
      ? Vector3.normalize(flatUp) : Vector3.rotate(Vector3.Forward(), view)
    const floorView = Quaternion.lookRotation(point(0, -1, 0), floorUp)
    const floorStretch = 1 / Math.max(0.57, Vector3.dot(screenUp, floorUp))
    for (let i = this.splashes.length - 1; i >= 0; i--) {
      const splash = this.splashes[i]
      const frame = Math.floor(splash.age / splash.duration * waterFrames)
      splash.age += dt
      if (frame >= waterFrames) {
        this.releaseSplash(this.splashes.splice(i, 1)[0])
        continue
      }
      const tr = Transform.getMutable(splash.entity)
      // Lay floor splashes just above the arena so the lower drops stay visible.
      const atFloor = splash.at.y <= arenaFloorY + 0.25
      const height = atFloor && !splash.area ? splash.size * floorStretch : splash.size
      const towardCamera = Vector3.normalize(Vector3.subtract(camera, splash.at))
      const contact = Vector3.add(splash.at, atFloor ? point(0, 0.10, 0) : Vector3.scale(towardCamera, 0.32))
      const spriteUp = atFloor ? floorUp : screenUp
      // Align the atlas origin at (64, 68) with the contact point.
      tr.position = Vector3.add(contact, Vector3.scale(spriteUp, height * (4 / 128)))
      tr.rotation = atFloor ? floorView : view
      tr.scale = point(splash.size, height, 1)
      if (frame !== splash.frame) {
        MeshRenderer.setPlane(splash.entity, splashUVs[frame])
        if (splash.area) this.drawWash(splash.area, splash.at, frame, floorView)
        splash.frame = frame
      }
      VisibilityComponent.getMutable(splash.entity).visible = true
    }
  }

  update(dt: number, camera: Point, rig?: Rig, playerMuzzle?: (at: Point) => Point) {
    // Prime the materials on hidden geometry before the first shot can show them.
    if (!this.waterWarmed && this.imageReady(cryoAtlasPath)) {
      this.release('splash', this.take('splash'))
      const stream = Array.from({ length: streamSegments }, () => this.take('stream'))
      for (const entity of stream) this.release('stream', entity)
      this.waterWarmed = true
    }
    if (!this.washWarmed && this.imageReady(cryoWashPath)) {
      this.release('wash', this.take('wash'))
      this.washWarmed = true
    }
    for (let i = this.streams.length - 1; i >= 0; i--) {
      const stream = this.streams[i]
      stream.age += dt
      if (stream.landed) stream.landed.age += dt
      else if (stream.cast === undefined) stream.from = playerMuzzle?.(stream.flight.to) ?? stream.flight.from
      else if (stream.flight.side) stream.from = rig?.socket(stream.flight.side, true) ?? stream.flight.from

      if (stream.landed ? stream.landed.age >= streamDrainSeconds : stream.age > stream.flight.duration + 0.2) {
        this.releaseStream(this.streams.splice(i, 1)[0])
      } else this.drawStream(stream, camera)
    }
    for (let i = this.chips.length - 1; i >= 0; i--) {
      const c = this.chips[i]
      c.age += dt
      if (c.age >= c.life) {
        this.release(c.mesh, this.chips.splice(i, 1)[0].entity)
        continue
      }
      const tr = Transform.getMutable(c.entity)
      const pos = Vector3.add(c.at, Vector3.scale(c.velocity, c.age))
      pos.y -= 2.4 * c.age * c.age
      tr.position = pos
      const size = c.size * (1 - (c.age / c.life) ** 2)
      tr.scale = point(size, size, size)
    }
    this.updateShell(dt, rig)
    this.updateSplashes(dt, camera)
  }

  clear(cast?: number) {
    if (cast === undefined && this.playerCube !== undefined) {
      this.release('cube', this.playerCube)
      this.playerCube = undefined
    }
    for (let i = this.streams.length - 1; i >= 0; i--) {
      if (cast === undefined || this.streams[i].cast === cast) this.releaseStream(this.streams.splice(i, 1)[0])
    }
    for (let i = this.chips.length - 1; i >= 0; i--) {
      const c = this.chips[i]
      if (cast === undefined || c.cast === cast) this.release(c.mesh, this.chips.splice(i, 1)[0].entity)
    }
    for (let i = this.splashes.length - 1; i >= 0; i--) {
      if (cast === undefined || this.splashes[i].cast === cast) this.releaseSplash(this.splashes.splice(i, 1)[0])
    }
    if (this.shell && (cast === undefined || this.shell.cast === cast)) {
      this.release('cube', this.shell.entity)
      this.shell = undefined
    }
  }
}
