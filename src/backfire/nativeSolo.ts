import { hasCompletedTutorial, type Rewards } from './progression'
import { uniqueSaveId, type NativeRankedStore } from './rankedStore'
import { verifySoloRun, verifySoloTutorial, type SoloTicket } from './soloRun'
import {
  soloChunkSize, soloMaxChunks, soloUploadWindow, type ServerMessage, type SoloKind, type SoloPiece, type SoloPrepare,
  type SoloRejection
} from './wire'

const maxActiveTickets = 4
const maxRetainedTickets = 8
const maxSceneTickets = 512
const ticketLifetimeMs = 2 * 60 * 60 * 1000
const outcomeLifetimeMs = 10 * 60 * 1000
const uploadIdleMs = 2 * 60 * 1000
const maxBufferedCharacters = 8 * 1024 * 1024
const maxQueuedReplays = 6
const maxConcurrentSaves = 4
const requestPattern = /^[a-zA-Z0-9_-]{1,96}$/

type Outcome = { accepted: boolean; reason?: SoloRejection }
type RecordUpload = {
  total: number
  next: number
  filled: number
  updatedAt: number
  characters: number
  pieces: string[]
  outcome?: Outcome
}
type Attempt = {
  wallet: string
  requestId: string
  ticket: SoloTicket
  expiresAt: number
  uploads: Map<SoloKind, RecordUpload>
}
type Verified = { reward?: Rewards; tutorialComplete: boolean }
type ReplayJob = {
  attempt: Attempt
  kind: SoloKind
  upload: RecordUpload
  receivedAt: number
  nextAt: number
  verifier?: Generator<void, Verified | undefined>
  verified?: Verified
}

export class NativeSoloAttempts {
  private readonly attempts = new Map<string, Attempt[]>()
  private readonly jobs: ReplayJob[] = []
  private bufferedCharacters = 0
  private tickets = 0
  private saving = 0
  private nextSweepAt = 0

  constructor(private readonly store: NativeRankedStore,
    private readonly send: (wallet: string, message: ServerMessage) => void) {}

  prepare(wallet: string, message: SoloPrepare) {
    if (typeof message.requestId !== 'string' || !requestPattern.test(message.requestId)) return
    const now = Date.now()
    this.sweep(now)
    const list = this.attempts.get(wallet) ?? []
    const existing = list.find(attempt => attempt.requestId === message.requestId && attempt.expiresAt > now)
    if (existing) {
      this.send(wallet, { type: 'soloTicket', requestId: existing.requestId, ticket: existing.ticket })
      return
    }
    if (message.newVisit === true) {
      // On rejoin, reclaim abandoned tickets for this wallet. Uploads that have
      // started keep their receipts and can finish independently of the new visit.
      for (let index = list.length - 1; index >= 0; index--) {
        if (!list[index].uploads.size) this.remove(list, index)
      }
    }
    const active = list.filter(attempt => attempt.expiresAt > now && !attempt.uploads.get('finish')?.outcome)
    if (active.length >= maxActiveTickets || this.tickets >= maxSceneTickets) {
      this.send(wallet, { type: 'soloResult', id: message.requestId, accepted: false, reason: 'capacity' })
      return
    }
    if (list.length >= maxRetainedTickets) {
      const removable = list.findIndex(attempt => !this.pending(attempt) &&
        (attempt.expiresAt <= now || attempt.uploads.get('finish')?.outcome))
      if (removable < 0) {
        this.send(wallet, { type: 'soloResult', id: message.requestId, accepted: false, reason: 'capacity' })
        return
      }
      this.remove(list, removable)
    }
    const profile = this.store.profile(wallet)
    const ticket = {
      id: uniqueSaveId(),
      seed: Math.floor(Math.random() * 0x100000000),
      profile,
      guidedFirstFight: !hasCompletedTutorial(profile)
    }
    list.push({ wallet, requestId: message.requestId, ticket, expiresAt: now + ticketLifetimeMs, uploads: new Map() })
    this.attempts.set(wallet, list)
    this.tickets++
    this.send(wallet, { type: 'soloTicket', requestId: message.requestId, ticket })
  }

  discard(wallet: string, id: string) {
    if (typeof id !== 'string' || !requestPattern.test(id)) return
    const list = this.attempts.get(wallet)
    if (!list) return
    const index = list.findIndex(attempt => attempt.ticket.id === id && attempt.uploads.size === 0)
    if (index < 0) return
    this.remove(list, index)
    if (!list.length) this.attempts.delete(wallet)
  }

  release(wallet: string) {
    const list = this.attempts.get(wallet)
    if (!list) return
    for (let index = list.length - 1; index >= 0; index--) {
      const attempt = list[index]
      if (!this.pending(attempt) && !attempt.uploads.get('finish')?.outcome) this.remove(list, index)
    }
    if (!list.length) this.attempts.delete(wallet)
  }

  piece(wallet: string, message: SoloPiece) {
    const { id, index, total, data } = message
    const kind = message.kind ?? 'finish'
    if ((kind !== 'tutorial' && kind !== 'finish') || typeof id !== 'string' || !requestPattern.test(id) ||
      !Number.isInteger(index) || !Number.isInteger(total) || total < 1 || total > soloMaxChunks ||
      index < 0 || index >= total || typeof data !== 'string' || !data.length || data.length > soloChunkSize) return
    const now = Date.now()
    const attempt = this.attempts.get(wallet)?.find(entry => entry.ticket.id === id && entry.expiresAt > now)
    if (!attempt) {
      const accepted = kind === 'finish' && this.store.hasSettled(wallet, id)
      this.result(wallet, id, kind, accepted ? { accepted } : { accepted, reason: 'expired' })
      return
    }
    let upload = attempt.uploads.get(kind)
    if (!upload) {
      if (index >= soloUploadWindow) { this.progress(wallet, id, kind, 0); return }
      upload = { total, next: 0, filled: 0, updatedAt: now, characters: 0, pieces: new Array(total) }
      attempt.uploads.set(kind, upload)
    }
    if (upload.outcome) { this.result(wallet, id, kind, upload.outcome); return }
    const last = upload.filled + 1 === upload.total
    if (upload.total === total && index >= upload.next && index < upload.next + soloUploadWindow &&
      upload.pieces[index] === undefined &&
      this.bufferedCharacters + data.length <= maxBufferedCharacters &&
      (!last || this.jobs.length + this.saving < maxQueuedReplays)) {
      upload.pieces[index] = data
      upload.filled++
      upload.characters += data.length
      this.bufferedCharacters += data.length
      while (upload.next < upload.total && upload.pieces[upload.next] !== undefined) upload.next++
      upload.updatedAt = now
      if (last) this.jobs.push({ attempt, kind, upload, receivedAt: now, nextAt: now })
    }
    this.progress(wallet, id, kind, upload.next)
  }

  hasPending(wallet: string) {
    return this.attempts.get(wallet)?.some(attempt => this.pending(attempt)) ?? false
  }

  private pending(attempt: Attempt) {
    for (const upload of attempt.uploads.values()) {
      if (upload.next === upload.total && !upload.outcome) return true
    }
    return false
  }

  tick() {
    const now = Date.now()
    this.sweep(now)
    const budget = Math.min(4, this.jobs.length)
    for (let step = 0; step < budget && Date.now() - now < 5; step++) {
      const job = this.jobs.shift()!
      if (job.attempt.expiresAt <= now) {
        this.finish(job, { accepted: false, reason: 'expired' })
        continue
      }
      if (job.nextAt > now || job.verified && this.saving >= maxConcurrentSaves) {
        this.jobs.push(job)
        continue
      }
      if (!job.verified && !this.advance(job)) continue
      if (!job.verified || this.saving >= maxConcurrentSaves) {
        this.jobs.push(job)
        continue
      }
      this.saving++
      void this.save(job).finally(() => { this.saving-- })
    }
  }

  private advance(job: ReplayJob) {
    try {
      if (!job.verifier) {
        const json = job.upload.pieces.join('')
        this.clearPieces(job.upload)
        job.verifier = this.verify(job.attempt.ticket, job.kind, JSON.parse(json))
      }
      const step = job.verifier.next()
      if (!step.done) return true
      job.verifier = undefined
      if (step.value) {
        job.verified = step.value
        return true
      }
    } catch (error) {
      if (!(error instanceof SyntaxError)) console.error('[BACKFIRE] Solo replay rejected', error)
    }
    this.finish(job, { accepted: false, reason: 'invalid' })
    return false
  }

  private *verify(ticket: SoloTicket, kind: SoloKind, raw: unknown): Generator<void, Verified | undefined> {
    if (kind === 'tutorial') {
      const completed = yield* verifySoloTutorial(ticket, raw, ticket.guidedFirstFight)
      return completed ? { tutorialComplete: true } : undefined
    }
    return yield* verifySoloRun(ticket, raw, ticket.guidedFirstFight)
  }

  private async save(job: ReplayJob) {
    const { wallet, ticket } = job.attempt
    const verified = job.verified!
    try {
      if (verified.tutorialComplete) await this.store.completeTutorial(wallet)
      if (verified.reward?.coins || verified.reward?.stars) {
        await this.store.settle(wallet, ticket.id, verified.reward, job.receivedAt)
      }
      this.finish(job, { accepted: true })
    } catch (error) {
      console.error('[BACKFIRE] Solo settlement will retry', error)
      job.nextAt = Date.now() + 2000
      this.jobs.push(job)
    }
  }

  private finish(job: ReplayJob, outcome: Outcome) {
    const { attempt, kind, upload } = job
    this.clearPieces(upload)
    upload.outcome = outcome
    if (kind === 'finish') {
      const tutorial = attempt.uploads.get('tutorial')
      // Keep the ticket available while an accepted checkpoint is still being written.
      if (!tutorial || tutorial.outcome || tutorial.next < tutorial.total) {
        attempt.expiresAt = Math.min(attempt.expiresAt, Date.now() + outcomeLifetimeMs)
      }
    }
    this.result(attempt.wallet, attempt.ticket.id, kind, outcome)
  }

  private progress(wallet: string, id: string, kind: SoloKind, next: number) {
    this.send(wallet, { type: 'soloProgress', id, kind, next })
  }

  private result(wallet: string, id: string, kind: SoloKind, outcome: Outcome) {
    this.send(wallet, { type: 'soloResult', id, kind, ...outcome,
      ...(outcome.accepted ? { profile: this.store.profile(wallet) } : {}) })
  }

  private sweep(now: number) {
    if (now < this.nextSweepAt) return
    this.nextSweepAt = now + 30_000
    for (const [wallet, list] of this.attempts) {
      for (let index = list.length - 1; index >= 0; index--) {
        const attempt = list[index]
        if (attempt.expiresAt <= now && !this.pending(attempt)) {
          this.remove(list, index)
          continue
        }
        for (const [kind, upload] of attempt.uploads) {
          if (!upload.outcome && upload.next < upload.total && now - upload.updatedAt > uploadIdleMs) {
            this.clearPieces(upload)
            upload.outcome = { accepted: false, reason: 'expired' }
            if (kind === 'finish' && !this.pending(attempt)) {
              attempt.expiresAt = Math.min(attempt.expiresAt, now + outcomeLifetimeMs)
            }
          }
        }
      }
      if (!list.length) this.attempts.delete(wallet)
    }
  }

  private remove(list: Attempt[], index: number) {
    for (const upload of list[index].uploads.values()) this.clearPieces(upload)
    list.splice(index, 1)
    this.tickets--
  }

  private clearPieces(upload: RecordUpload) {
    this.bufferedCharacters -= upload.characters
    upload.characters = 0
    upload.pieces.length = 0
  }
}
