import { Quaternion, Vector3 } from '@dcl/sdk/math'
import { arenaFloorY, center, point, type Shape } from './rules'

// Keep both layers flat, with enough clearance for the floor logo.
const markerY = arenaFloorY + 0.016
const up = Vector3.Up()
const flat = Quaternion.fromEulerDegrees(90, 0, 0)

function projectWarning(shape: Shape) {
  let at = shape.at
  let mark = at
  let rotation = flat
  let width: number, length: number, markSize: number
  if (shape.kind === 'disk' || shape.kind === 'ring') {
    width = length = shape.radius * 2
    markSize = width * 0.61
    if (shape.kind === 'ring') {
      // The middle of the ring is safe. Put the X on its dangerous band facing the arena center.
      const heading = Math.atan2(center.z - at.z, center.x - at.x)
      const distance = (shape.radius + shape.inner) / 2
      mark = point(at.x + Math.cos(heading) * distance, at.y, at.z + Math.sin(heading) * distance)
      markSize = shape.radius - shape.inner
    }
  } else {
    const delta = point(shape.end.x - at.x, 0, shape.end.z - at.z)
    length = Vector3.length(delta)
    width = shape.width
    if (length > 0) rotation = Quaternion.lookRotation(up, delta)
    mark = Vector3.lerp(at, shape.end, shape.kind === 'cone' ? 0.65 : 0.5)
    markSize = Math.min(shape.kind === 'cone' ? width * 0.65 : width, length) * 0.86
    at = Vector3.lerp(at, shape.end, 0.5)
  }

  return {
    at: point(at.x, markerY, at.z),
    rotation, width, length, markSize,
    mark: point(mark.x, markerY + 0.006, mark.z),
    markRotation: flat
  }
}

const projections = new WeakMap<Shape, ReturnType<typeof projectWarning>>()

export function warningProjection(shape: Shape) {
  const cached = projections.get(shape)
  if (cached) return cached
  const projection = projectWarning(shape)
  projections.set(shape, projection)
  return projection
}
