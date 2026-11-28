import { timers } from '@dcl/sdk/ecs'
import { playerDisplayName } from './playerName'

const metadataUrl = 'https://asset-bundle-registry.decentraland.org/profiles/metadata'

async function fetchNames(wallets: readonly string[]) {
  const names = new Map<string, string>()
  let timeout: ReturnType<typeof timers.setTimeout> | undefined
  try {
    const request = fetch(metadataUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: wallets })
    })
    const deadline = new Promise<undefined>(resolve => {
      timeout = timers.setTimeout(() => resolve(undefined), 1500)
    })
    const response = await Promise.race([request, deadline])
    if (!response?.ok) return names
    const profiles: unknown = await response.json()
    if (!Array.isArray(profiles)) return names
    for (const profile of profiles) {
      if (typeof profile?.pointer !== 'string') continue
      const wallet = profile.pointer.toLowerCase()
      const name = playerDisplayName(profile.name)
      if (name && wallets.includes(wallet)) names.set(wallet, name)
    }
  } catch {
    // Saved names are still available if the profile service is unreachable.
  } finally {
    if (timeout !== undefined) timers.clearTimeout(timeout)
  }
  return names
}

export function createProfileNameLookup() {
  const cache = new Map<string, { expires: number; name: Promise<string | undefined> }>()

  return async (wallets: readonly string[]) => {
    const now = Date.now()
    for (const [wallet, entry] of cache) {
      if (entry.expires <= now) cache.delete(wallet)
    }
    const missing = [...new Set(wallets)].filter(wallet => !cache.has(wallet))
    if (missing.length) {
      const lookup = fetchNames(missing)
      for (const wallet of missing) {
        const entry = { expires: Infinity, name: lookup.then(names => names.get(wallet)) }
        cache.set(wallet, entry)
        void entry.name.then(name => { entry.expires = Date.now() + (name ? 60_000 : 5_000) })
      }
    }
    return new Map(await Promise.all(wallets.map(async wallet => [wallet, await cache.get(wallet)?.name] as const)))
  }
}
