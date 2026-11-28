import { engine, Entity, Material, MaterialTransparencyMode, MeshRenderer, TextureWrapMode, Transform, VisibilityComponent } from '@dcl/sdk/ecs'
import { Quaternion, Vector3 } from '@dcl/sdk/math'
import { distanceXZ, ground, point, type Point } from './rules'

export const tutorialTrailTexture = 'assets/Backfire/Fx/tutorial-arrow-rounded-proportional.png'
const width = 0.85
const flowSpeed = 1
export const tutorialTrailColor = { r: 1, g: 0.88, b: 0.48 }

// Ride A Fish uses a camera-facing ribbon with square texture tiles that scroll toward the pickup.
export class TutorialTrail {
  private ribbon?: Entity
  private phase = 0

  update(dt: number, source: Point, camera: Point, target?: Point) {
    const length = target ? distanceXZ(source, target) : 0
    if (!target || length <= 0.2) {
      if (this.ribbon !== undefined && VisibilityComponent.get(this.ribbon).visible) {
        VisibilityComponent.getMutable(this.ribbon).visible = false
      }
      return
    }

    const ribbon = this.ribbon ??= this.createRibbon()
    const center = point((source.x + target.x) / 2, ground(target).y + 0.5, (source.z + target.z) / 2)
    const direction = point((target.x - source.x) / length, 0, (target.z - source.z) / length)
    const toCamera = Vector3.subtract(camera, center)
    const side = Vector3.cross(direction, toCamera)
    const normal = Vector3.lengthSquared(side) > 0.001
      ? Vector3.normalize(Vector3.cross(direction, side))
      : Vector3.Up()
    const transform = Transform.getMutable(ribbon)
    transform.position = center
    transform.rotation = Quaternion.lookRotation(normal, direction)
    transform.scale = Vector3.create(width, length, 1)

    // Anchor the tiles at the goal so walking does not restart the pattern.
    this.phase = (this.phase + dt * flowSpeed / width) % 1
    const mesh = MeshRenderer.getMutable(ribbon).mesh
    if (mesh?.$case === 'plane') {
      const uvs = mesh.plane.uvs
      uvs[1] = uvs[7] = uvs[9] = uvs[15] = -this.phase - length / width
      uvs[3] = uvs[5] = uvs[11] = uvs[13] = -this.phase
    }
    if (!VisibilityComponent.get(ribbon).visible) VisibilityComponent.getMutable(ribbon).visible = true
  }

  private createRibbon() {
    const ribbon = engine.addEntity()
    Transform.create(ribbon)
    MeshRenderer.setPlane(ribbon, [0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 1, 0, 1, 0])
    const texture = Material.Texture.Common({ src: tutorialTrailTexture, wrapMode: TextureWrapMode.TWM_REPEAT })
    Material.setPbrMaterial(ribbon, {
      texture, albedoColor: { ...tutorialTrailColor, a: 1 },
      emissiveTexture: texture, emissiveColor: tutorialTrailColor, emissiveIntensity: 1,
      alphaTest: 0.5, transparencyMode: MaterialTransparencyMode.MTM_ALPHA_TEST, castShadows: false,
      metallic: 0, roughness: 1, specularIntensity: 0
    })
    VisibilityComponent.create(ribbon, { visible: false })
    return ribbon
  }
}
