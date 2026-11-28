import { Vector3 } from '@dcl/sdk/math'
import { clamp01, distanceXZ, point, Point, projectilePoint } from './rules'
import type { WardenMotion, WeakPointPart } from './wardenMotion'

export const salvoLanes = [-1, 0, 1] as const
export const salvoTargets = ['leftShoulder', 'head', 'rightShoulder'] as const satisfies readonly WeakPointPart[]
export const salvoInterval = 0.16
export const salvoDuration = 1.12

export type MissileFlight = {
  from: Point; to: Point; duration: number; lane?: number; trajectory?: 'arc' | 'lob' | 'rain'; targetPart?: WeakPointPart
}

// Salvo paths fan out on ascent, then descend onto their individual targets.
export function missilePoint(flight: MissileFlight, progress: number, to = flight.to): Point {
  const t = clamp01(progress)
  const { from, lane } = flight
  if (flight.trajectory === 'lob') {
    const rise = Math.min(7, 3.8 + distanceXZ(from, to) * 0.2)
    return projectilePoint(from, to, t, rise)
  }
  if (lane === undefined || flight.trajectory === 'arc') return projectilePoint(from, to, t)
  const distance = Math.max(distanceXZ(from, to), 0.01)
  const lateralX = (to.z - from.z) / distance
  const lateralZ = (from.x - to.x) / distance
  const u = 1 - t
  const approach = t * t * (3 - 2 * t)
  const fan = 3 * u * t * lane * 4.2
  const crest = Math.max(from.y, to.y) + 11.5
  return point(from.x + (to.x - from.x) * approach + lateralX * fan,
    u ** 3 * from.y + 3 * u * t * crest + t ** 3 * to.y,
    from.z + (to.z - from.z) * approach + lateralZ * fan)
}

export function salvoContact(warden: Pick<WardenMotion, 'weakPointHitVolume'>, targetPart: WeakPointPart, from: Point): Point {
  const { center, radius } = warden.weakPointHitVolume(targetPart)
  const horizontal = Math.max(0.01, distanceXZ(center, from))
  const towardMuzzle = point((from.x - center.x) / horizontal, 1.65, (from.z - center.z) / horizontal)
  return Vector3.add(center, Vector3.scale(Vector3.normalize(towardMuzzle), radius))
}
