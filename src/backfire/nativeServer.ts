import { AvatarBase, engine, PlayerIdentityData, Transform, type Entity } from '@dcl/sdk/ecs'
import { Storage, type GetValuesResult } from '@dcl/sdk/server'
import { backfireRoom, sendNativeUpdate } from './nativeMessages'
import { NativeSoloAttempts } from './nativeSolo'
import { playerDisplayName } from './playerName'
import { createProfileNameLookup } from './profileNames'
import { RankedRun } from './rankedRun'
import { NativeRankedStore, tutorialKey, uniqueSaveId } from './rankedStore'
import { kinds } from './rules'
import type { ClientMessage, ServerMessage, SoloPrepare } from './wire'

async function readEntries<T>(read: (offset: number) => Promise<GetValuesResult>) {
  const entries: { key: string; value: T }[] = []
  let offset = 0
  for (;;) {
    const page = await read(offset)
    for (const { key, value } of page.data) entries.push({ key, value: value as T })
    offset += page.data.length
    if (offset >= page.pagination.total) return entries
    if (!page.data.length) throw new Error('Incomplete Backfire progress listing')
  }
}

const maxSessions = 512
const soloIdleMs = 2 * 60 * 60 * 1000
const walletAddress = /^0x[\da-f]{40}$/

const commands = new Set(['target', 'targetClear', 'dodge', 'continueIntro', 'equip', 'rematch', 'leaderboard', 'upgrade'])

type Session = {
  run?: RankedRun
  solo: boolean
  lastSeen: number
  lastResume: number
  windowAt: number
  messages: number
  hasObservedPosition: boolean
  sawPlayerEntity: boolean
  nextBoard: number
  buying: boolean
}

export function startNativeServer() {
  console.log('[BACKFIRE] Native save service started')
  const store = new NativeRankedStore({
    rounds: prefix => readEntries(offset => Storage.getValues({ prefix, offset, limit: 100 })),
    saveRound: (key, value) => Storage.set(key, value),
    upgrades: (wallet, prefix) => readEntries(offset => Storage.player.getValues(wallet, { prefix, offset, limit: 100 })),
    saveUpgrade: (wallet, key, value) => Storage.player.set(wallet, key, value),
    tutorialComplete: async wallet => await Storage.player.get(wallet, tutorialKey, { fresh: true }) === true,
    saveTutorial: wallet => Storage.player.set(wallet, tutorialKey, true)
  }, createProfileNameLookup())
  const sessions = new Map<string, Session>()
  const loading = new Set<string>()
  const players = new Map<string, Entity>()
  let sequence = 0
  const send = (wallet: string, message: ServerMessage) => {
    sendNativeUpdate(wallet, sequence = sequence % 0x7ffffffe + 1, message)
  }
  const solo = new NativeSoloAttempts(store, send)
  const startRanked = (wallet: string) => new RankedRun(wallet, store.profile(wallet), store,
    message => send(wallet, message), uniqueSaveId, true)

  async function join(wallet: string, entity: Entity | undefined, prepare?: SoloPrepare) {
    if (sessions.size + loading.size >= maxSessions) return
    loading.add(wallet)
    try {
      const avatar = entity === undefined ? undefined : AvatarBase.getOrNull(entity)
      const guest = entity !== undefined && PlayerIdentityData.getOrNull(entity)?.isGuest
      const profile = await store.load(wallet, playerDisplayName(avatar?.name) ?? (guest ? 'Guest' : undefined))
      if (!prepare && !players.has(wallet)) {
        store.release(wallet)
        return
      }
      const now = Date.now()
      sessions.set(wallet, { solo: Boolean(prepare), lastSeen: now, lastResume: now,
        windowAt: now, messages: 0, hasObservedPosition: false, sawPlayerEntity: players.has(wallet),
        nextBoard: 0, buying: false,
        ...(prepare ? {} : { run: startRanked(wallet) }) })
      if (prepare) {
        send(wallet, { type: 'profile', profile })
        solo.prepare(wallet, prepare)
      }
    } catch (error) {
      console.error('[BACKFIRE] Could not load saved progress', error)
      send(wallet, { type: 'error', message: 'Could not load saved progress. RetryingΓÇª' })
    } finally {
      loading.delete(wallet)
    }
  }

  backfireRoom.onMessage('backfireJoin', (_event, context) => {
    const wallet = context?.from.toLowerCase()
    if (!wallet) return
    const entity = players.get(wallet)
    if (entity === undefined) return
    const session = sessions.get(wallet)
    if (!session) {
      if (!loading.has(wallet)) void join(wallet, entity)
      return
    }
    if (!session.run) {
      session.run = startRanked(wallet)
      session.lastResume = Date.now()
      return
    }
    const now = Date.now()
    if (now - session.lastResume >= 1000) {
      session.lastResume = now
      session.run.resume()
    }
  })

  async function sendLeaderboard(wallet: string) {
    try {
      const board = await store.leaderboard(wallet)
      send(wallet, { type: 'leaderboard', board })
    } catch (error) {
      console.error('[BACKFIRE] Could not load leaderboard', error)
      send(wallet, { type: 'error', message: 'Could not load the leaderboard.' })
    }
  }

  async function upgrade(wallet: string, session: Session, message: Extract<ClientMessage, { type: 'upgrade' }>) {
    session.buying = true
    try {
      const { profile, bought } = await store.upgrade(wallet, message.weapon, message.expectedLevel)
      send(wallet, { type: 'upgrade', profile, bought })
    } catch (error) {
      console.error('[BACKFIRE] Could not save upgrade', error)
      send(wallet, { type: 'upgrade', profile: store.profile(wallet), bought: false })
    } finally {
      session.buying = false
    }
  }

  backfireRoom.onMessage('backfireAction', ({ json }, context) => {
    const wallet = context?.from.toLowerCase()
    if (!wallet || !walletAddress.test(wallet) || json.length > 2048) return
    const entity = players.get(wallet)
    let message: ClientMessage
    try { message = JSON.parse(json) as ClientMessage } catch { return }
    if (!message) return
    const session = sessions.get(wallet)
    if (!session) {
      // The room event carries the authenticated participant. Some headless runtimes
      // don't expose the participant as a PlayerIdentityData entity.
      if (message.type === 'soloPrepare' && !loading.has(wallet)) void join(wallet, entity, message)
      return
    }
    const now = Date.now()
    if (entity === undefined && !session.solo && message.type !== 'soloPrepare') return
    session.lastSeen = now
    if (now - session.windowAt >= 1000) {
      session.windowAt = now
      session.messages = 0
    }
    if (++session.messages > 100) return
    if (message.type === 'soloPrepare') {
      session.solo = true
      solo.prepare(wallet, message)
    } else if (message.type === 'soloPiece') {
      if (session.solo) solo.piece(wallet, message)
    } else if (message.type === 'soloDiscard') {
      if (session.solo) solo.discard(wallet, message.id)
    } else if (session.solo && message.type === 'leaderboard') {
      if (now < session.nextBoard) return
      session.nextBoard = now + 750
      void sendLeaderboard(wallet)
    } else if (session.solo && message.type === 'upgrade') {
      if (!session.buying && kinds.includes(message.weapon) && Number.isInteger(message.expectedLevel)) {
        void upgrade(wallet, session, message)
      }
    } else if (message.type === 'position') {
      if (!session.hasObservedPosition) session.run?.updateReportedPosition(message.at)
    } else if (commands.has(message.type)) {
      session.run?.handle(message)
    }
  })

  engine.addSystem(dt => {
    players.clear()
    for (const [entity, identity] of engine.getEntitiesWith(PlayerIdentityData)) {
      const wallet = identity.address.toLowerCase()
      if (walletAddress.test(wallet)) players.set(wallet, entity)
    }
    const now = Date.now()
    for (const [wallet, session] of sessions) {
      const entity = players.get(wallet)
      if (entity !== undefined) {
        session.lastSeen = now
        session.sawPlayerEntity = true
        if (session.run) {
          const transform = Transform.getOrNull(entity)
          // Some World servers carry scene messages without an avatar Transform.
          session.hasObservedPosition = Boolean(transform && session.run.updateObservedPosition(transform.position))
        }
      } else if (now - session.lastSeen > (session.solo && !session.sawPlayerEntity ? soloIdleMs : 6000) &&
        !session.buying && !solo.hasPending(wallet) &&
        (session.run?.canRelease ?? true)) {
        sessions.delete(wallet)
        solo.release(wallet)
        store.release(wallet)
        continue
      }
      session.run?.tick(Math.min(dt, 0.1))
    }
    solo.tick()
  })
}
