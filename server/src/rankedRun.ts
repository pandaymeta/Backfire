import { randomUUID } from 'node:crypto'
import type { Profile } from '../../src/backfire/progression'
import { RankedRun as SharedRankedRun } from '../../src/backfire/rankedRun'
import type { RankedProgressStore } from '../../src/backfire/rankedStore'
import type { ServerMessage } from '../../src/backfire/wire'

export class RankedRun extends SharedRankedRun {
  constructor(wallet: string, profile: Profile, store: RankedProgressStore,
    send: (message: ServerMessage) => void, guidedFirstFight = false) {
    super(wallet, profile, store, send, randomUUID, guidedFirstFight)
  }
}
