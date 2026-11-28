import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { Pool } from 'pg'
import { WebSocket, WebSocketServer } from 'ws'
import { authenticate, expireProofs } from './auth'
import { Repository } from './repository'
import { RankedRun } from './rankedRun'
import { hasCompletedTutorial } from '../../src/backfire/progression'
import type { ClientMessage, ServerMessage } from '../../src/backfire/wire'

async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required for the ranked service')
  const pool = new Pool({ connectionString: process.env.DATABASE_URL })
  pool.on('error', error => console.error('BACKFIRE database connection failed', error.message))
  const repository = new Repository({
    query: (sql, args) => pool.query(sql, args),
    async transaction(work) {
      const connection = await pool.connect()
      try {
        await connection.query('BEGIN')
        const result = await work(connection)
        await connection.query('COMMIT')
        return result
      } catch (error) {
        await connection.query('ROLLBACK')
        throw error
      } finally { connection.release() }
    }
  })
  await repository.setup()
  const service = await startRankedService(repository, Number(process.env.PORT || 8740), process.env.HOST || '127.0.0.1')
  console.log('BACKFIRE ranked service listening on', service.port)
  async function stop() { await service.stop(); await pool.end() }
  process.once('SIGINT', () => void stop())
  process.once('SIGTERM', () => void stop())
}

export async function startRankedService(repository: Repository, port: number, host: string, resolveName = playerName) {
  const runs = new Map<string, { run: RankedRun; socket: WebSocket }>()
  const tickets = new Map<string, { wallet: string; expiry: number }>()
  const connecting = new Set<string>()
  const server = createServer(async (request, response) => {
    response.setHeader('Access-Control-Allow-Origin', '*')
    response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('Content-Type', 'application/json')
    const reply = (status: number, body: object) => {
      response.writeHead(status).end(JSON.stringify(body))
    }
    if (request.method === 'OPTIONS') {
      response.setHeader('Access-Control-Allow-Headers', request.headers['access-control-request-headers'] ?? 'content-type')
      response.writeHead(204).end()
      return
    }
    if (request.method === 'GET' && request.url === '/health') return reply(200, { ok: true })
    if (request.method !== 'POST' || request.url !== '/session') return reply(404, { error: 'Route not found' })
    try {
      const wallet = await authenticate(request)
      if (!wallet) return reply(401, { error: 'A signed Decentraland wallet session is required' })
      const ticket = randomBytes(32).toString('base64url')
      tickets.set(ticket, { wallet, expiry: Date.now() + 30_000 })
      reply(200, { ticket })
    } catch {
      reply(401, { error: 'Invalid signature' })
    }
  })
  const sockets = new WebSocketServer({ server, path: '/battle', maxPayload: 2048, perMessageDeflate: false })
  sockets.on('connection', socket => {
    let actor: RankedRun | undefined
    let authenticating = false
    let budget = 0, windowStart = performance.now()
    const send = (message: ServerMessage) => {
      if (socket.readyState !== WebSocket.OPEN) return
      if (socket.bufferedAmount > 256_000) { socket.close(1008, 'Connection too slow'); return }
      socket.send(JSON.stringify(message))
    }
    const authTimeout = setTimeout(() => { if (!actor) socket.close(1008, 'Authentication timeout') }, 10_000)
    socket.on('close', () => clearTimeout(authTimeout))
    socket.on('error', () => socket.close())
    socket.on('message', async data => {
      const now = performance.now()
      if (now - windowStart >= 1000) { budget = 0; windowStart = now }
      if (++budget > 100) { socket.close(1008, 'Too many requests'); return }
      let message: ClientMessage
      try { message = JSON.parse(data.toString()) } catch { return }
      if (!message || typeof message !== 'object') return
      if (actor) { actor.handle(message); return }
      if (authenticating) return
      if (message.type !== 'authenticate' || typeof message.ticket !== 'string') {
        socket.close(1008, 'Authenticate first')
        return
      }
      const ticket = tickets.get(message.ticket)
      tickets.delete(message.ticket)
      if (!ticket || ticket.expiry <= Date.now()) { socket.close(1008, 'Session expired'); return }
      const { wallet } = ticket
      if (connecting.has(wallet) || runs.has(wallet)) {
        send({ type: 'error', message: 'Your ranked session is still active' })
        socket.close(1008, 'Session already active')
        return
      }
      authenticating = true
      connecting.add(wallet)
      try {
        const name = await resolveName(wallet)
        const profile = await repository.player(wallet, name)
        if (socket.readyState !== WebSocket.OPEN) return
        actor = new RankedRun(wallet, profile, repository, send,
          message.guidedFirstFight === true && !hasCompletedTutorial(profile))
        runs.set(wallet, { run: actor, socket })
        clearTimeout(authTimeout)
      } catch {
        send({ type: 'error', message: 'Saved progress could not be loaded' })
        socket.close(1011, 'Profile unavailable')
      } finally {
        connecting.delete(wallet)
        authenticating = false
      }
    })
  })
  let previous = performance.now()
  const gameLoop = setInterval(() => {
    const now = performance.now(), step = (now - previous) / 1000
    previous = now
    for (const [wallet, { run, socket }] of runs) {
      if (socket.readyState === WebSocket.OPEN || run.unsettled) run.tick(step)
      else runs.delete(wallet)
    }
  }, 25)
  const expiryLoop = setInterval(() => {
    const now = Date.now()
    expireProofs(now)
    for (const [key, ticket] of tickets) if (ticket.expiry <= now) tickets.delete(key)
  }, 10_000)
  server.listen(port, host)
  try { await once(server, 'listening') } catch (error) {
    clearInterval(gameLoop)
    clearInterval(expiryLoop)
    throw error
  }
  const address = server.address() as AddressInfo
  return {
    port: address.port,
    async stop() {
      clearInterval(gameLoop)
      clearInterval(expiryLoop)
      for (const socket of sockets.clients) socket.terminate()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  }
}

async function playerName(wallet: string) {
  try {
    const response = await fetch('https://peer.decentraland.org/lambdas/profile/' + wallet,
      { signal: AbortSignal.timeout(2000) })
    if (response.ok) {
      const data = await response.json() as { avatars?: { name?: string }[] }
      const name = data.avatars?.[0]?.name?.trim().slice(0, 32)
      if (name) return name
    }
  } catch {}
  return wallet.slice(0, 6) + '…' + wallet.slice(-4)
}

if (require.main === module) void main().catch(error => { console.error(error); process.exitCode = 1 })
