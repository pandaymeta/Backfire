export const shopCollection = '0x650e32ca685639fdd05a2340e0a92150018ef594'
export const shopItems = [
  { id: 1, name: 'Gloves', coins: 100, total: 1000 },
  { id: 3, name: 'Boots', coins: 100, total: 1000 },
  { id: 0, name: 'Pants', coins: 200, total: 1000 },
  { id: 4, name: 'Jacket', coins: 200, total: 1000 },
  { id: 2, name: 'Helmet', coins: 400, total: 100 },
  { id: 5, name: 'Jetpack', coins: 1000, total: 50 }
] as const

export type ShopItem = typeof shopItems[number]
export type ShopItemId = ShopItem['id']
export type ShopStatus = 'pending' | 'minted' | 'refunded'
export type ShopStock = { id: ShopItemId; remaining: number; total: number; permitted?: boolean }
export type ShopView = {
  stock: ShopStock[]
  purchases: Partial<Record<ShopItemId, ShopStatus>>
  owned?: ShopItemId[]
  trading: boolean
  wallet: boolean
}

export const findShopItem = (id: unknown) => shopItems.find(item => item.id === id)

export const isShopSold = (view: ShopView | undefined, id: ShopItemId) => {
  const purchase = view?.purchases[id]
  return purchase === 'minted' || (purchase !== 'pending' && view?.owned?.includes(id) === true)
}

export async function readOwnedShopItems(wallet: string): Promise<ShopItemId[]> {
  if (!/^0x[0-9a-f]{40}$/.test(wallet)) return []
  const owned = new Set<ShopItemId>()
  const options = { method: 'GET', timeout: 4500 }
  for (let skip = 0; ;) {
    const response = await fetch('https://marketplace-api.decentraland.org/v1/nfts?first=100&contractAddress=' +
      shopCollection + '&owner=' + wallet + '&skip=' + skip, options)
    if (!response.ok) throw new Error('Wearable ownership unavailable')
    const { data, total } = await response.json() as {
      data: { nft: { contractAddress: string; owner: string; itemId: string } }[]
      total: number
    }
    if (!Array.isArray(data) || !Number.isSafeInteger(total) || total < 0) throw new Error('Invalid wearable ownership response')
    for (const row of data) {
      if (row.nft?.contractAddress?.toLowerCase() !== shopCollection || row.nft.owner?.toLowerCase() !== wallet) continue
      const item = shopItems.find(item => String(item.id) === row.nft.itemId)
      if (item) owned.add(item.id)
    }
    skip += data.length
    if (owned.size === shopItems.length || skip >= total) return [...owned]
    if (!data.length) throw new Error('Incomplete wearable ownership response')
  }
}

export async function readMarketplaceStock(timeout = 4500): Promise<ShopStock[]> {
  const url = 'https://marketplace-api.decentraland.org/v1/items?first=24&contractAddress=' + shopCollection
  const options = { method: 'GET', timeout }
  const response = await fetch(url, options)
  if (!response.ok) throw new Error('Marketplace stock unavailable')
  const { data } = await response.json() as { data: { contractAddress: string; itemId: string; available: string }[] }
  return shopItems.flatMap(item => {
    const entry = data.find(row => row.contractAddress.toLowerCase() === shopCollection && row.itemId === String(item.id))
    const remaining = Number(entry?.available)
    return Number.isInteger(remaining) && remaining >= 0 && remaining <= item.total
      ? [{ id: item.id, total: item.total, remaining }] : []
  })
}
