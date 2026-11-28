import { scene } from '../scene.json'

const parcelSize = 16
const [baseX, baseZ] = scene.base.split(',').map(Number)
const parcels = scene.parcels.map(parcel => parcel.split(',').map(Number))
const parcelXs = parcels.map(([x]) => x - baseX)
const parcelZs = parcels.map(([, z]) => z - baseZ)

export const sceneBounds = {
  minX: Math.min(...parcelXs) * parcelSize,
  minZ: Math.min(...parcelZs) * parcelSize,
  maxX: (Math.max(...parcelXs) + 1) * parcelSize,
  maxZ: (Math.max(...parcelZs) + 1) * parcelSize
}
