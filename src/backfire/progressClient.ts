import { executeTask, timers } from '@dcl/sdk/ecs'
import { getUserData } from '~system/UserIdentity'
import { getRealm } from '~system/Runtime'
import { playerDisplayName } from './playerName'
import { awardedStars, hasCompletedTutorial, newProfile, Profile, purchaseUpgrade, Leaderboard, PracticeAction, PracticeProfile, Rewards } from './progression'
import type { BossMode, Weapon } from './rules'
import { encodeSoloTape, SoloRun, soloStep, type SoloTape, type SoloTicket } from './soloRun'
import { soloChunkSize, soloMaxChunks, type ClientMessage, type Effect, type ServerMessage, type Snapshot,
  soloUploadWindow, type SoloKind } from './wire'
import { backfireRoom } from './nativeMessages'

const practiceSaveTimeoutMs = 1200
const accountLoadTimeoutMs = 22000
const replyTimeoutMs = 1750
const uploadTimeoutMs = 180_000

type Upload = {
  id: string; kind: SoloKind; coins: number; pieces: string[]
  next: number; sent: number; retryAt: number; expiresAt: number
}

const newRequestId = () => Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12)

export class Progression {
  profile: Profile = newProfile()
  menu: 'upgrades' | 'leaderboard' | undefined
  upgradeTab: 'weapons' | 'boss' = 'weapons'
  private returnToUpgrades = false
  selected: Weapon = 'flame'
  bossMode: BossMode = 'normal'
  board?: Leaderboard
  playerName?: string
  boardPage = 0
  boardRefreshing = false
  boardNotice = ''
  saveNotice = ''
  notice = ''
  waitingForReward = false
  buying = false
  upgradeAt = -1
  upgradedWeapon?: Weapon
  uiTime = 0
  private purchase?: Weapon
  starting = true
  connectionStatus = 'Connecting to the game server…'
  ranked = false
  frame?: Snapshot
  readonly effects: Effect[] = []
  private awaitingNative = false
  private accountDeadline = 0
  private boardDeadline = 0
  private purchaseDeadline = 0
  private prepare?: { id: string; retryAt: number }
  private nextTicket?: SoloTicket
  private run?: SoloRun
  private activeTicket?: SoloTicket
  private runLevels?: Profile['levels']
  private accumulator = 0
  private lastProfilePacket = 0
  private readonly uploads: Upload[] = []
  private unsavedCoins = 0
  private readonly packets = new Map<number, { parts: string[]; remaining: number }>()
  private practiceTutorialComplete = false
  private practicePlayer?: string
  private practiceRound?: string

  get tutorialComplete() { return this.practiceTutorialComplete || hasCompletedTutorial(this.profile) }
  get combatLevels() { return this.runLevels ?? this.profile.levels }
  get visibleCoins() {
    return this.profile.coins + this.unsavedCoins + this.uploads.reduce((total, upload) => total + upload.coins, 0)
  }

  constructor() {
    backfireRoom.onMessage('backfireUpdate', part => this.receivePart(part))
    timers.setInterval(() => this.updateConnection(), 1000)
  }

  start() {
    if (!this.starting) return
    this.accountDeadline ||= Date.now() + accountLoadTimeoutMs
    executeTask(async () => {
      try {
        const [realm, user] = await Promise.all([getRealm({}), getUserData({})])
        if (!this.starting) return
        const identity = user.data
        this.playerName = playerDisplayName(identity?.displayName)
        if (realm.realmInfo?.isPreview) {
          this.practicePlayer = identity?.hasConnectedWeb3 ? identity.userId.toLowerCase() : 'guest'
          try { await this.requestPractice({ type: 'load' }) } catch { this.practiceRound = undefined }
        }
        if (!this.starting) return
        if (this.practiceRound) {
          this.starting = false
          return
        }
        // Ranked saves use the scene room sender, including for guests without a connected wallet.
        this.awaitingNative = true
        this.requestTicket()
        this.updateConnection()
      } catch {
        if (!this.starting) return
        this.connectionStatus = 'Retrying Decentraland sign-in…'
        timers.setTimeout(() => this.start(), 2000)
      }
    })
  }

  private updateConnection() {
    const now = Date.now()
    if (this.starting && this.accountDeadline && now >= this.accountDeadline) {
      // Keep this playthrough local if Explorer cannot reach the account service.
      console.log('[BACKFIRE] Profile unavailable before startup deadline. Scene room ready:', backfireRoom.isReady())
      this.awaitingNative = false
      this.prepare = undefined
      this.starting = false
      this.saveNotice = 'Saved progress unavailable. This session is unranked.'
    }
    if (this.boardRefreshing && now >= this.boardDeadline) {
      this.boardRefreshing = false
      this.boardNotice = 'Could not refresh standings. Try again.'
    }
    if (this.buying && this.purchase && now >= this.purchaseDeadline) {
      this.buying = false
      this.purchase = undefined
      this.notice = 'Could not confirm the upgrade.'
    }
    if (this.prepare && now >= this.prepare.retryAt && this.canSend()) {
      this.prepare.retryAt = now + replyTimeoutMs
      if (this.starting) this.connectionStatus = 'Loading saved progress…'
      this.post({ type: 'soloPrepare', requestId: this.prepare.id, newVisit: this.starting })
    }
    this.pumpUpload(now)
  }

  private canSend() {
    // Account requests only need the scene room. The local fight never needs a CRDT sync.
    return this.awaitingNative && backfireRoom.isReady()
  }

  private post(message: ClientMessage, onError?: () => void) {
    if (!this.canSend()) return false
    void backfireRoom.send('backfireAction', { json: JSON.stringify(message) }).catch(() => onError?.())
    return true
  }

  private requestTicket() {
    if (!this.awaitingNative || this.nextTicket || this.prepare) return
    this.prepare = { id: newRequestId(), retryAt: 0 }
  }

  private refreshTicket() {
    if (this.nextTicket) this.post({ type: 'soloDiscard', id: this.nextTicket.id })
    this.nextTicket = undefined
    this.requestTicket()
    this.updateConnection()
  }

  private startRun(ticket: SoloTicket, ranked: boolean, rematch?: { bossMode: BossMode; revive: boolean }) {
    this.activeTicket = ranked ? ticket : undefined
    this.runLevels = ticket.profile.levels
    this.accumulator = 0
    this.effects.length = 0
    this.frame = undefined
    this.run = new SoloRun(ticket, frame => {
      this.effects.push(...frame.effects)
      this.frame = frame
    }, ranked ? (tape, reward) => this.queueUpload(ticket.id, 'finish', tape, reward.coins) : undefined)
    if (rematch) this.run.input({ type: 'beginRematch', ...rematch })
    // Get the next attempt ready while this one is running. The first guided
    // run can prefetch once its tutorial checkpoint is acknowledged.
    if (hasCompletedTutorial(this.profile)) this.requestTicket()
  }

  tickSolo(dt: number) {
    const run = this.run
    if (!run) return
    this.accumulator += Math.min(dt, 0.2)
    while (this.accumulator >= soloStep) {
      this.accumulator -= soloStep
      const hadTutorial = run.tutorialComplete
      const hadResult = Boolean(run.result)
      run.step()
      if (!hadTutorial && run.tutorialComplete) {
        this.practiceTutorialComplete = true
        if (!run.result && this.activeTicket) {
          const tape = run.captureTape()
          if (tape) this.queueUpload(this.activeTicket.id, 'tutorial', tape, 0)
          else this.saveNotice = 'Tutorial progress could not be saved.'
        }
      }
      if (!hadResult && run.result) {
        if (!this.activeTicket || !run.recordedResult) {
          this.unsavedCoins += run.result.coins
          this.saveNotice = 'Fight rewards are session-only.'
        }
      }
    }
  }

  private queueUpload(id: string, kind: SoloKind, tape: SoloTape, coins: number) {
    const encoded = encodeSoloTape(tape)
    const count = Math.ceil(encoded.length / soloChunkSize)
    if (count > soloMaxChunks || this.uploads.length >= 5) {
      this.unsavedCoins += coins
      this.saveNotice = 'This fight could not be saved. Rewards are session-only.'
      return
    }
    const pieces: string[] = []
    for (let pos = 0; pos < encoded.length; pos += soloChunkSize) pieces.push(encoded.slice(pos, pos + soloChunkSize))
    this.uploads.push({ id, kind, coins, pieces, next: 0, sent: 0, retryAt: 0, expiresAt: Date.now() + uploadTimeoutMs })
    this.syncRewardState()
  }

  private pumpUpload(now: number) {
    const upload = this.uploads[0]
    if (!upload) return
    if (now >= upload.expiresAt) {
      this.uploads.shift()
      this.unsavedCoins += upload.coins
      this.saveNotice = upload.kind === 'tutorial' ? 'Tutorial save timed out.' : 'Fight save timed out.'
      this.syncRewardState()
      return
    }
    if (!this.canSend()) return
    const { id, kind, next, pieces } = upload
    if (now >= upload.retryAt) {
      upload.sent = Math.min(next, pieces.length - 1)
      upload.retryAt = now + replyTimeoutMs
    }
    for (let i = upload.sent; i < Math.min(next + soloUploadWindow, pieces.length); i++) {
      this.post({ type: 'soloPiece', id, kind, index: i, total: pieces.length, data: pieces[i] })
      upload.sent = i + 1
    }
  }

  private syncRewardState() {
    this.waitingForReward = this.uploads.some(upload => upload.kind === 'finish')
  }

  private receivePart({ id, part, count, json }: { id: number; part: number; count: number; json: string }) {
    if (!this.awaitingNative || id < 1 || count < 1 || count > 32 || part < 0 || part >= count) return
    let payload = json
    if (count > 1) {
      let packet = this.packets.get(id)
      if (!packet) {
        const oldest = this.packets.keys().next().value
        if (this.packets.size >= 16 && oldest !== undefined) this.packets.delete(oldest)
        packet = { parts: new Array<string>(count), remaining: count }
        this.packets.set(id, packet)
      }
      if (packet.parts.length !== count || packet.parts[part] !== undefined) return
      packet.parts[part] = json
      if (--packet.remaining > 0) return
      payload = packet.parts.join('')
      this.packets.delete(id)
    }
    let message: ServerMessage
    try { message = JSON.parse(payload) as ServerMessage } catch { return }
    this.receive(message, id)
  }

  private updateProfile(profile: Profile, packet: number) {
    if (packet <= this.lastProfilePacket) return
    this.lastProfilePacket = packet
    this.profile = profile
  }

  private receive(message: ServerMessage, packet: number) {
    switch (message.type) {
      case 'profile':
        this.updateProfile(message.profile, packet)
        return
      case 'soloTicket': {
        if (message.requestId !== this.prepare?.id) return
        this.prepare = undefined
        const { ticket } = message
        if (this.starting) {
          this.updateProfile(ticket.profile, packet)
          this.starting = false
          this.ranked = true
          this.startRun(ticket, true)
          console.log('[BACKFIRE] Saved progress loaded for solo play')
        } else if (this.matchesProfile(ticket)) this.nextTicket = ticket
        else {
          this.post({ type: 'soloDiscard', id: ticket.id })
          if (hasCompletedTutorial(this.profile)) this.requestTicket()
        }
        return
      }
      case 'soloProgress': {
        const upload = this.uploads[0]
        if (upload?.id !== message.id || upload.kind !== message.kind || message.next <= upload.next) return
        upload.next = Math.min(message.next, upload.pieces.length)
        upload.retryAt = Date.now() + replyTimeoutMs
        upload.expiresAt = Date.now() + uploadTimeoutMs
        this.pumpUpload(Date.now())
        return
      }
      case 'soloResult': {
        if (message.id === this.prepare?.id) {
          this.prepare.retryAt = Date.now() + replyTimeoutMs
          return
        }
        const upload = this.uploads[0]
        if (upload?.id !== message.id || upload.kind !== message.kind) return
        this.uploads.shift()
        if (message.accepted && message.profile) {
          this.updateProfile(message.profile, packet)
          this.saveNotice = ''
          this.requestTicket()
        } else {
          this.unsavedCoins += upload.coins
          this.saveNotice = upload.kind === 'tutorial' ? 'Tutorial progress could not be saved.' :
            'This fight could not be saved. Rewards are session-only.'
        }
        this.syncRewardState()
        this.pumpUpload(Date.now())
        return
      }
      case 'leaderboard':
        this.board = message.board
        this.boardRefreshing = false
        this.boardNotice = ''
        return
      case 'upgrade':
        this.updateProfile(message.profile, packet)
        if (message.bought && this.purchase) this.markUpgrade(this.purchase, this.uiTime)
        this.purchase = undefined
        this.buying = false
        this.notice = message.bought ? '' : 'Upgrade unavailable'
        if (message.bought) this.refreshTicket()
        return
      case 'error':
        if (this.starting) this.connectionStatus = 'Retrying saved progress…'
        else if (this.boardRefreshing) {
          this.boardRefreshing = false
          this.boardNotice = 'Could not refresh standings. Try again.'
        } else {
          this.buying = false
          this.purchase = undefined
          this.notice = message.message
        }
    }
  }

  private matchesProfile(ticket: SoloTicket) {
    const { flame, ice, rocket, tesla } = this.profile.levels
    const levels = ticket.profile.levels
    return flame === levels.flame && ice === levels.ice && rocket === levels.rocket && tesla === levels.tesla &&
      hasCompletedTutorial(ticket.profile) === this.tutorialComplete
  }

  send(message: ClientMessage) {
    const run = this.run
    if (!run || this.starting) return false
    switch (message.type) {
      case 'position':
      case 'target':
      case 'targetClear':
      case 'dodge':
      case 'continueIntro':
      case 'equip':
        run.input(message)
        return true
      case 'rematch': {
        const ticket = this.nextTicket
        this.nextTicket = undefined
        const ranked = ticket !== undefined && this.matchesProfile(ticket)
        const profile = { ...this.profile, tutorialComplete: this.tutorialComplete }
        const selected = ranked ? ticket : { id: newRequestId(), seed: Math.floor(Math.random() * 0x100000000), profile }
        if (ticket && !ranked) this.post({ type: 'soloDiscard', id: ticket.id })
        if (ranked) this.saveNotice = ''
        else this.saveNotice = 'Ranked saving is reconnecting. This fight is unranked.'
        this.startRun(selected, ranked, { bossMode: message.bossMode ?? this.bossMode, revive: this.frame?.result?.won === true })
        return true
      }
      case 'leaderboard':
        return this.post(message)
      case 'upgrade':
        return this.post(message, () => {
          this.buying = false
          this.purchase = undefined
          this.notice = 'Could not confirm the upgrade.'
        })
      default:
        return false
    }
  }

  private async requestPractice(action: PracticeAction) {
    const request = async (): Promise<PracticeProfile | undefined> => {
      const response = await fetch('http://127.0.0.1:8741/progress', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...action, player: this.practicePlayer })
      })
      if (!response.ok) throw new Error('Practice save unavailable')
      if (action.type === 'completeTutorial') return
      return response.json()
    }

    let timer = 0
    const deadline = new Promise<never>((_, reject) => {
      timer = timers.setTimeout(() => reject(new Error('Practice save timed out')), practiceSaveTimeoutMs)
    })
    try {
      const state = await Promise.race([request(), deadline])
      if (!state || (action.type === 'load' && !this.starting)) return
      this.profile = state.profile
      this.practiceRound = state.roundId
      if (action.type === 'upgrade' && state.bought) this.markUpgrade(action.weapon, this.uiTime)
    } finally {
      timers.clearTimeout(timer)
    }
  }

  private savePractice(action: Extract<PracticeAction, { type: 'settle' | 'upgrade' }>, applyLocally: () => void) {
    this.waitingForReward = action.type === 'settle'
    this.buying = action.type === 'upgrade'
    executeTask(async () => {
      try {
        await this.requestPractice(action)
      } catch {
        // Keep the loaded profile and finish this preview in memory after a save failure.
        this.practiceRound = undefined
        applyLocally()
      } finally {
        this.waitingForReward = false
        this.buying = false
      }
    })
  }

  completePracticeTutorial() {
    this.practiceTutorialComplete = true
    if (!this.practiceRound) return
    executeTask(async () => {
      try { await this.requestPractice({ type: 'completeTutorial' }) }
      catch { console.error('[BACKFIRE] Tutorial completion could not be saved to preview progress') }
    })
  }

  practiceFinish(reward: Rewards) {
    const stars = awardedStars(reward)
    if (!reward.coins && !stars) return
    const credit = () => {
      this.profile = { ...this.profile, coins: this.profile.coins + reward.coins, stars: this.profile.stars + stars }
    }
    if (this.practiceRound) this.savePractice({ type: 'settle', roundId: this.practiceRound, reward }, credit)
    else credit()
  }

  openUpgrades() {
    this.upgradeTab = 'weapons'
    this.menu = 'upgrades'
  }

  openBoard() {
    if (this.menu === 'leaderboard' || this.buying) return
    this.returnToUpgrades = this.menu === 'upgrades'
    this.menu = 'leaderboard'
    this.boardPage = 0
    this.notice = ''
    if (this.ranked && !this.board) this.refreshBoard()
  }

  refreshBoard() {
    if (this.menu !== 'leaderboard' || !this.ranked || this.boardRefreshing) return
    this.boardNotice = ''
    this.boardRefreshing = this.send({ type: 'leaderboard' })
    this.boardDeadline = Date.now() + 5000
    if (!this.boardRefreshing) this.boardNotice = 'Standings are unavailable. Try again.'
  }

  closeBoard() {
    if (this.menu !== 'leaderboard') return
    this.menu = this.returnToUpgrades ? 'upgrades' : undefined
    this.returnToUpgrades = false
  }

  private markUpgrade(weapon: Weapon, at: number) {
    this.upgradedWeapon = weapon
    this.upgradeAt = at
  }

  buy(weapon: Weapon, at: number) {
    const expectedLevel = this.profile.levels[weapon]
    if (this.starting || this.buying || this.waitingForReward) return
    if (this.ranked) {
      this.purchase = weapon
      this.buying = this.send({ type: 'upgrade', weapon, expectedLevel })
      this.purchaseDeadline = Date.now() + 6000
      if (!this.buying) this.purchase = undefined
      return
    }
    const updated = purchaseUpgrade(this.profile, weapon, expectedLevel)
    if (updated) {
      const applyUpgrade = (when: number) => {
        this.profile = updated
        this.markUpgrade(weapon, when)
      }
      if (this.practiceRound) this.savePractice({ type: 'upgrade', weapon, expectedLevel }, () => applyUpgrade(this.uiTime))
      else applyUpgrade(at)
    }
  }
}
