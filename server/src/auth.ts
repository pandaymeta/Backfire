import { Authenticator, AUTH_CHAIN_HEADER_PREFIX, AUTH_METADATA_HEADER, AUTH_TIMESTAMP_HEADER } from '@dcl/crypto'
import type { AuthChain } from '@dcl/crypto'
import type { IncomingMessage } from 'node:http'

const ttl = 90_000
const used = new Map<string, number>()

export async function authenticate(request: IncomingMessage) {
  const stamp = request.headers[AUTH_TIMESTAMP_HEADER]
  const metadata = request.headers[AUTH_METADATA_HEADER]
  if (typeof stamp !== 'string' || typeof metadata !== 'string' || !/^\d{13}$/.test(stamp)) return
  const now = Date.now()
  if (Math.abs(now - Number(stamp)) > ttl) return
  const chain: AuthChain = []
  for (let i = 0; i < 8; i++) {
    const value = request.headers[AUTH_CHAIN_HEADER_PREFIX + i]
    if (typeof value !== 'string') break
    try { chain.push(JSON.parse(value)) } catch { return }
  }
  const owner = chain[0]?.payload
  const wallet = typeof owner === 'string' ? owner.toLowerCase() : undefined
  if (chain.length < 3 || !wallet || !/^0x[0-9a-f]{40}$/.test(wallet)) return
  const proof = chain[chain.length - 1]?.signature
  if (!proof || used.has(proof)) return
  const payload = ('post:/session:' + stamp + ':' + metadata).toLowerCase()
  const result = await Authenticator.authorizeSignature(payload, chain, undefined, {
    service: 'backfire', operation: 'play'
  }, now)
  if (!result.ok || used.has(proof)) return
  used.set(proof, Number(stamp) + ttl)
  return wallet
}

export function expireProofs(now: number) {
  for (const [proof, until] of used) if (now >= until) used.delete(proof)
}
