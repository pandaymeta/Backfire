import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type IncomingMessage } from 'node:http'
import { resolve } from 'node:path'
import { kinds, playerHeartCount } from '../../src/backfire/rules'
import { bossStarMultipliers, type PracticeAction, type PracticeProfile, type Rewards } from '../../src/backfire/progression'
import { Repository, type Database } from './repository'

type PreviewDatabase = Database & { exec(sql: string): Promise<unknown>; close(): Promise<void> }
const { PGlite } = require('@electric-sql/pglite') as { PGlite: new (dataDir: string) => PreviewDatabase }

const validPlayer = (player: unknown): player is string =>
  typeof player === 'string' && /^(guest|0x[0-9a-f]{40})$/.test(player)
const validStat = (n: unknown, max = 2_147_483_647): n is number =>
  typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= max

async function readJson(request: IncomingMessage) {
  const body = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > 2048) throw new Error('Request too large')
    body.push(chunk)
  }
  return JSON.parse(Buffer.concat(body).toString('utf8'))
}

export async function startPreviewSave(dataDir: string, port = 8741) {
  const db = new PGlite(dataDir)
  try {
    const profileStore = new Repository({
      async query(sql, args) {
        if (args) return db.query(sql, args)
        await db.exec(sql)
        return { rows: [] }
      },
      transaction: work => db.transaction(work)
    })
    await profileStore.setup()
    const server = createServer(async (request, response) => {
      const origin = request.headers.origin
      if (origin && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
        response.writeHead(403).end()
        return
      }
      const reply = (status: number, body: object) => {
        response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
        response.end(JSON.stringify(body))
      }
      if (origin) response.setHeader('Access-Control-Allow-Origin', origin)
      if (request.method === 'OPTIONS') {
        response.writeHead(204, { 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Content-Type' }).end()
        return
      }
      if (request.method === 'GET' && request.url === '/health') return reply(200, { ok: true })
      if (request.method !== 'POST' || request.url !== '/progress') return reply(404, { error: 'Route not found' })
      let input: (PracticeAction & { player: string }) | null
      try { input = await readJson(request) } catch { return reply(400, { error: 'Invalid save request' }) }
      if (!validPlayer(input?.player)) return reply(400, { error: 'Invalid player' })
      const { player } = input
      try {
        let state: PracticeProfile
        switch (input.type) {
          case 'load': {
            const profile = await profileStore.player(player, 'You')
            state = { profile, roundId: randomUUID() }
            break
          }
          case 'completeTutorial':
            await profileStore.completeTutorial(player)
            return reply(200, { ok: true })
          case 'settle': {
            const { roundId } = input
            const r: Rewards | undefined = input.reward
            if (typeof roundId !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(roundId) ||
              !r || !validStat(r.coins) || !validStat(r.stars, playerHeartCount) ||
              (r.starMultiplier !== undefined && !Object.values(bossStarMultipliers).includes(r.starMultiplier)) ||
              !validStat(r.combatMs) || !validStat(r.hits)) return reply(400, { error: 'Invalid round reward' })
            const profile = await profileStore.settle(player, roundId, r)
            state = { profile, roundId: randomUUID() }
            break
          }
          case 'upgrade': {
            if (!kinds.includes(input.weapon) || !validStat(input.expectedLevel, 4))
              return reply(400, { error: 'Invalid upgrade' })
            const result = await profileStore.upgrade(player, input.weapon, input.expectedLevel)
            state = { ...result, roundId: randomUUID() }
            break
          }
          default: return reply(400, { error: 'Invalid save operation' })
        }
        return reply(200, state)
      } catch {
        return reply(500, { error: 'Practice progress could not be saved' })
      }
    })
    server.listen(port, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Preview save address unavailable')
    return {
      port: address.port,
      async stop() {
        await new Promise<void>((done, fail) => server.close(error => error ? fail(error) : done()))
        await db.close()
      }
    }
  } catch (error) {
    await db.close()
    throw error
  }
}

async function main() {
  const service = await startPreviewSave(resolve(__dirname, '../.practice-progress'))
  console.log('BACKFIRE preview progress listening on', service.port)
  process.once('SIGINT', () => void service.stop())
  process.once('SIGTERM', () => void service.stop())
}

if (require.main === module) void main().catch(error => { console.error(error); process.exitCode = 1 })
