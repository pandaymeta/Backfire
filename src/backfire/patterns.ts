import { Point, Shape, Weapon, arenaRecoveryRadius, center, distanceXZ, flameTickCount, flameTickInterval, ground, point, wardenVoltStrikeSeconds, weapons, withinArena } from './rules'

import { salvoInterval, salvoLanes } from './rockets'

const warningFloorRadius = 24.4

// The impact hits when the field activates. The warning tail also allows hits while the marker remains visible.
// A null warning tail marks a visual-only field.
export type Field = { shape: Shape; type: Weapon; delay: number; duration: number; warningTail: number | null; freezing?: boolean }
const disk = (at: Point, radius: number): Shape => ({ kind: 'disk', at: ground(at), radius })

function extendLane(from: Point, target: Point, overrun: number) {
  const length = Math.max(distanceXZ(from, target), 0.001)
  const dx = (target.x - from.x) / length
  const dz = (target.z - from.z) / length
  const x = target.x - center.x
  const z = target.z - center.z
  const outward = x * dx + z * dz
  // Keep lanes on the arena floor or the outer ledge, depending on where the cast was aimed.
  const limit = distanceXZ(target, center) <= warningFloorRadius ? warningFloorRadius : arenaRecoveryRadius + 0.5
  const edge = Math.sqrt(Math.max(0, outward ** 2 + limit ** 2 - x ** 2 - z ** 2)) - outward
  const along = Math.max(0, Math.min(overrun, edge))
  return ground(point(target.x + dx * along, target.y, target.z + dz * along))
}

const wardenRocketFlightSeconds = 0.55
const wardenRocketRadius = 5.5
const wardenVolleyFlightSeconds = 0.90
const rocketStagger = (salvoLanes.length - 1) * salvoInterval

const field = (shape: Shape, type: Weapon, delay = 0, duration = 0.3, warningTail: number | null = 0): Field =>
  ({ shape, type, delay, duration, warningTail })

function impactDisk(target: Point, radius: number): Shape {
  // Keep in-ring impacts on the floor. A shot at the ledge lands where the player stood.
  const at = distanceXZ(center, target) <= warningFloorRadius ? withinArena(target, warningFloorRadius - radius) : target
  return disk(at, radius)
}

function rocketVolley(target: Point, random: () => number): Field[] {
  const radius = wardenRocketRadius
  const minOffset = 2 * radius + 1.25
  const maxOffset = minOffset + 1.25
  const nearFence = distanceXZ(center, target) + maxOffset + radius > warningFloorRadius
  const inward = Math.atan2(center.z - target.z, center.x - target.x)
  const heading = nearFence ? inward + (random() - 0.5) * 0.30 : random() * Math.PI * 2
  const delay = wardenVolleyFlightSeconds + rocketStagger

  // A gap from the target and at least 60 degrees between the flanks keep all three disks apart.
  // Aim the flanks inward near the fence so their spacing survives without clamping.
  return [
    field(disk(target, radius), 'rocket', delay),
    ...[-1, 1].map((side, index) => {
      const angle = heading + side * (Math.PI / 6 + random() * 0.16)
      const offset = minOffset + (maxOffset - minOffset) * random()
      const landing = point(target.x + Math.cos(angle) * offset, target.y, target.z + Math.sin(angle) * offset)
      return field(disk(landing, radius), 'rocket', delay + (index + 1) * salvoInterval)
    })
  ]
}

export function basicFields(
  weapon: Weapon, origin: Point, target: Point, reach: number = weapons[weapon].reach, ultimate = false, random = Math.random
): Field[] {
  switch (weapon) {
    case 'flame': {
      // The locked target sets the heading. Each attack uses the same footprint at its weapon level.
      const heading = Math.atan2(target.x - origin.x, target.z - origin.z)
      const rangeScale = reach / weapons.flame.reach
      const length = (ultimate ? 27 : 21) * rangeScale
      const width = (ultimate ? 17 : 12) * rangeScale
      const end = ground(point(origin.x + Math.sin(heading) * length, origin.y, origin.z + Math.cos(heading) * length))
      const duration = flameTickCount(ultimate) * flameTickInterval
      return [field({ kind: 'cone', at: ground(origin), end, width }, 'flame', 0, duration, duration)]
    }
    case 'ice': {
      const radius = wardenRocketRadius * (ultimate ? Math.SQRT2 : 1)
      const shape = impactDisk(target, radius)
      const flight = 0.13
      const impact = 0.28
      return [
        { ...field(shape, 'ice', flight, impact), freezing: ultimate },
        field(shape, 'ice', flight + impact, 1.42, null)
      ]
    }
    case 'rocket':
      return ultimate ? rocketVolley(target, random) :
        [field(impactDisk(target, wardenRocketRadius), 'rocket', wardenRocketFlightSeconds)]
    case 'tesla': {
      const end = extendLane(origin, target, ultimate ? 8 : 5)
      const width = ultimate ? 6 : 4
      const duration = ultimate ? 0.42 : 0.28
      return [field({ kind: 'line', at: ground(origin), end, width, solid: true }, 'tesla', 0, duration, wardenVoltStrikeSeconds(ultimate))]
    }
  }
}
