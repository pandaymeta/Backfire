import {
  Animator,
  engine,
  Entity,
  GltfContainer,
  GltfContainerLoadingState,
  LoadingState,
  Transform
} from '@dcl/sdk/ecs'
import { Quaternion, Vector3 } from '@dcl/sdk/math'

const walkClip = 'Robot_Combat_Patrol'
const equippedParts = 3

export class ArmoryBossRoam {
  private origin: Vector3 | undefined
  private parts: Entity[] = []
  private phase = 0

  /**
   * @param speed - Travel speed in metres per second
   * @param radius - Width of each patrol loop in metres from the starting point
   */
  constructor(
    public src: string,
    public entity: Entity,
    public speed: number = 1.15,
    public radius: number = 3.1
  ) {}

  start() {
    const position = Transform.get(this.entity).position
    this.origin = Vector3.create(position.x, position.y, position.z)
  }

  update(dt: number) {
    if (!this.origin || this.radius <= 0 || this.speed <= 0) return
    if (!this.parts.length && !this.startWalking()) return
    if (!this.parts.every(part => Animator.getClipOrNull(part, walkClip)?.playing)) return

    const forward = Math.hypot(Math.cos(this.phase), 1.4 * Math.cos(2 * this.phase))
    this.phase = (this.phase + this.speed * dt / (this.radius * forward)) % (2 * Math.PI)
    const root = Transform.getMutable(this.entity)
    root.position.x = this.origin.x + this.radius * Math.sin(this.phase)
    root.position.z = this.origin.z + 0.7 * this.radius * Math.sin(2 * this.phase)
    const yaw = Math.atan2(Math.cos(this.phase), 1.4 * Math.cos(2 * this.phase))
    root.rotation = Quaternion.fromEulerDegrees(0, yaw * 180 / Math.PI, 0)
  }

  private startWalking(): boolean {
    const parts = Array.from(engine.getEntitiesWith(Transform, GltfContainer, Animator))
      .filter(([, transform]) => transform.parent === this.entity)
      .map(([child]) => child)

    if (parts.length !== equippedParts || parts.some(part =>
      GltfContainerLoadingState.getOrNull(part)?.currentState !== LoadingState.FINISHED ||
      !Animator.getClipOrNull(part, walkClip)
    )) return false

    for (const part of parts) Animator.playSingleAnimation(part, walkClip, true)
    this.parts = parts
    console.log('Armory Boss started its patrol with three synchronized models.')
    return true
  }
}
