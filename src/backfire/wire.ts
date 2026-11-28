import type { Battle, Result, WeakPoint } from './battle'
import type { FX } from './fx'
import type { CoinPickup, Leaderboard, PowerUpPickup, Profile, VialPickup } from './progression'
import type { BossMode, Phase, Point, Weapon } from './rules'
import type { HitPulseTint, WardenFrame } from './wardenMotion'
import type { SoloTicket } from './soloRun'

export type SoloKind = 'tutorial' | 'finish'
export const soloChunkSize = 1400
export const soloMaxChunks = 1536
export const soloUploadWindow = 8

export type SoloPrepare = { type: 'soloPrepare'; requestId: string; newVisit: boolean }
export type SoloPiece = { type: 'soloPiece'; id: string; index: number; total: number; data: string; kind?: SoloKind }
export type SoloServiceAction = SoloPrepare | SoloPiece | { type: 'soloDiscard'; id: string }
export type SoloRejection = 'capacity' | 'expired' | 'invalid'

export type GroundEffect = { id: number; shape: Parameters<FX['ground']>[1]; tint: readonly number[]; alpha: number }
export type Effect =
  | ['sound', ...Parameters<FX['sound']>]
  | ['particle', ...Parameters<FX['particle']>]
  | ['sparks', ...Parameters<FX['sparks']>]
  | ['beam', ...Parameters<FX['beam']>]
  | ['voltStrike', ...Parameters<FX['voltStrike']>]
  | ['flameJet', ...Parameters<FX['flameJet']>]
  | ['igniteWarden', ...Parameters<FX['igniteWarden']>]
  | ['cryoLaunch', ...Parameters<FX['cryoLaunch']>]
  | ['cryoImpact', ...Parameters<FX['cryoImpact']>]
  | ['missileLaunch', ...Parameters<FX['missileLaunch']>]
  | ['missileImpact', ...Parameters<FX['missileImpact']>]
  | ['clear']
  | ['stopCast', number]
  | ['equip', Weapon]
  | ['playerAttack', Point]
  | ['playerKnockback', Point]
  | ['playerHit', ...Parameters<FX['playerHit']>]
  | ['holster']
  | ['respawn']
  | ['coin', CoinPickup, number]
  | ['vialPickup', VialPickup]

export type Snapshot = {
  now: number; phase: Phase; modal: boolean; hp: number; hearts: number
  bossMode?: BossMode
  cards: Weapon[]; choiceAt: number; flight?: { pick: number; when: number }
  loadout?: Battle['loadout']; overheating: boolean
  showResult: boolean; result?: Result; resultAt: number
  playerFreezeRemaining?: number
  powerUp?: PowerUpPickup; speedBoostRemaining?: number; weakPoint?: WeakPoint
  vial?: VialPickup; ultimateReady?: boolean; tutorialStep?: Battle['tutorialStep']
  rocketUltimate: boolean; fireCooldown: number; dodgeReady: boolean; cooldown: number; flash: number; flashTint?: HitPulseTint; flashAt: number; recoil: number
  pose: WardenFrame; coin?: CoinPickup; collectedCoins: number; ground: GroundEffect[]; effects: Effect[]
}

export type ClientMessage =
  | SoloServiceAction
  | { type: 'authenticate'; ticket: string; guidedFirstFight?: boolean }
  | { type: 'position'; at: Point }
  | { type: 'target'; camera: Point; at: Point; fire: boolean }
  | { type: 'targetClear' }
  | { type: 'dodge' }
  | { type: 'continueIntro'; bossMode?: BossMode }
  | { type: 'equip'; slot: number }
  | { type: 'rematch'; bossMode?: BossMode }
  | { type: 'leaderboard' }
  | { type: 'upgrade'; weapon: Weapon; expectedLevel: number }

export type ServerMessage =
  | { type: 'soloTicket'; requestId: string; ticket: SoloTicket }
  | { type: 'soloProgress'; id: string; kind: SoloKind; next: number }
  | { type: 'soloResult'; id: string; kind?: SoloKind; accepted: boolean; reason?: SoloRejection; profile?: Profile }
  | { type: 'profile'; profile: Profile }
  | { type: 'leaderboard'; board: Leaderboard }
  | { type: 'snapshot'; frame: Snapshot }
  | { type: 'settlement'; pending: boolean }
  | { type: 'upgrade'; profile: Profile; bought: boolean }
  | { type: 'error'; message: string }
