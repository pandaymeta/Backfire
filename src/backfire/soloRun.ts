import { hasCompletedTutorial, type Profile, type Rewards } from './progression'
import { RankedRun } from './rankedRun'
import { isBossMode, type BossMode, type Point } from './rules'
import type { ClientMessage, Snapshot } from './wire'

export type SoloTicket = { id: string; seed: number; profile: Profile; guidedFirstFight?: boolean }
export type SoloInput = Extract<ClientMessage, {
  type: 'position' | 'target' | 'targetClear' | 'dodge' | 'continueIntro' | 'equip'
}> | { type: 'beginRematch'; bossMode: BossMode; revive: boolean }
export type SoloTape = { ticks: number; inputs: [number, SoloInput][] }

export const soloStep = 1 / 30
export const soloMaxTicks = 30 * 60 * 25
const maxInputsPerTick = 8
const maxTapeInputs = soloMaxTicks * 3
const replayStepsPerSlice = 120
const quantization = 1000
const tapeVersion = 1
const modes = [undefined, 'normal', 'hard', 'extreme'] as const

function seededRandom(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 4294967296
  }
}

function record(raw: unknown) {
  return raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown> : undefined
}

function coordinate(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1024
}

function normalizePoint(raw: unknown): Point | undefined {
  const value = record(raw)
  if (!value) return
  const { x, y, z } = value
  if (!coordinate(x) || !coordinate(y) || !coordinate(z)) return
  const round = (n: number) => Math.round(n * quantization) / quantization || 0
  return { x: round(x), y: round(y), z: round(z) }
}

function normalizeInput(raw: unknown): SoloInput | undefined {
  const value = record(raw)
  switch (value?.type) {
    case 'position': {
      const at = normalizePoint(value.at)
      if (at) return { type: value.type, at }
      return
    }
    case 'target': {
      const at = normalizePoint(value.at)
      const camera = normalizePoint(value.camera)
      if (at && camera && typeof value.fire === 'boolean') return { type: value.type, at, camera, fire: value.fire }
      return
    }
    case 'targetClear':
    case 'dodge':
      return { type: value.type }
    case 'beginRematch':
      if (isBossMode(value.bossMode) && typeof value.revive === 'boolean') {
        return { type: value.type, bossMode: value.bossMode, revive: value.revive }
      }
      return
    case 'continueIntro': {
      const mode = value.bossMode
      if (mode === undefined) return { type: value.type }
      if (isBossMode(mode)) return { type: value.type, bossMode: mode }
      return
    }
    case 'equip':
      if (typeof value.slot === 'number' && Number.isInteger(value.slot) && value.slot >= 0 && value.slot <= 2) {
        return { type: value.type, slot: value.slot }
      }
  }
}

export function encodeSoloTape(tape: SoloTape): string {
  const data: number[] = []
  let tick = 0
  const writePoint = ({ x, y, z }: Point) => data.push(
    Math.round(x * quantization), Math.round(y * quantization), Math.round(z * quantization))
  for (const [at, command] of tape.inputs) {
    data.push(at - tick)
    tick = at
    switch (command.type) {
      case 'position':
        data.push(0)
        writePoint(command.at)
        break
      case 'target':
        data.push(command.fire ? 2 : 1)
        writePoint(command.camera)
        writePoint(command.at)
        break
      case 'targetClear':
        data.push(3)
        break
      case 'dodge':
        data.push(4)
        break
      case 'continueIntro':
        data.push(5, modes.indexOf(command.bossMode))
        break
      case 'equip':
        data.push(6, command.slot)
        break
      case 'beginRematch':
        data.push(7, modes.indexOf(command.bossMode), Number(command.revive))
        break
    }
  }
  return JSON.stringify([tapeVersion, tape.ticks, data])
}

function validTickCount(ticks: unknown): ticks is number {
  return typeof ticks === 'number' && Number.isInteger(ticks) && ticks > 0 && ticks <= soloMaxTicks
}

function* decodeSoloTape(raw: unknown[]): Generator<void, SoloTape | undefined> {
  const [version, ticks, data] = raw
  if (raw.length !== 3 || version !== tapeVersion || !validTickCount(ticks) || !Array.isArray(data) ||
    data.length > Math.min(maxTapeInputs, ticks * maxInputsPerTick) * 8) return

  const inputs: SoloTape['inputs'] = []
  let at = 0, index = 0
  const read = () => {
    const value: unknown = data[index++]
    return typeof value === 'number' && Number.isSafeInteger(value) ? value : NaN
  }
  const readPoint = () => ({ x: read() / quantization, y: read() / quantization, z: read() / quantization })
  while (index < data.length) {
    const delta = read(), code = read()
    if (!Number.isFinite(delta) || delta < 0 || at + delta >= ticks || inputs.length >= maxTapeInputs) return
    at += delta
    let command: SoloInput | undefined
    switch (code) {
      case 0:
        command = normalizeInput({ type: 'position', at: readPoint() })
        break
      case 1:
      case 2:
        command = normalizeInput({ type: 'target', camera: readPoint(), at: readPoint(), fire: code === 2 })
        break
      case 3:
        command = { type: 'targetClear' }
        break
      case 4:
        command = { type: 'dodge' }
        break
      case 5: {
        const mode = read()
        if (mode < 0 || mode >= modes.length || !Number.isFinite(mode)) return
        command = { type: 'continueIntro', bossMode: modes[mode] }
        break
      }
      case 6:
        command = normalizeInput({ type: 'equip', slot: read() })
        break
      case 7: {
        const mode = modes[read()], revive = read()
        if (!mode || (revive !== 0 && revive !== 1)) return
        command = { type: 'beginRematch', bossMode: mode, revive: revive === 1 }
        break
      }
    }
    if (!command) return
    inputs.push([at, command])
    if (inputs.length % 512 === 0) yield
  }
  return { ticks, inputs }
}

export class SoloRun {
  private readonly run: RankedRun
  private ticks = 0
  private commandsThisTick = 0
  private beganRematch = false
  private inputs?: SoloTape['inputs']
  private recorded = false
  result?: Rewards

  constructor(ticket: SoloTicket, snapshot: (frame: Snapshot) => void, onFinish?: (tape: SoloTape, reward: Rewards) => void,
    guidedFirstFight = ticket.guidedFirstFight ?? true) {
    if (onFinish) this.inputs = []
    this.run = new RankedRun('', ticket.profile, undefined, message => {
      if (message.type === 'snapshot') snapshot(message.frame)
    }, () => ticket.id, guidedFirstFight, {
      time: () => this.ticks * soloStep * 1000,
      random: seededRandom(ticket.seed),
      finish: reward => {
        this.result = reward
        const tape = this.captureTape()
        if (tape && onFinish) {
          this.recorded = true
          onFinish(tape, reward)
        }
      }
    })
  }

  get tickCount() { return this.ticks }
  get tutorialComplete() { return this.run.tutorialComplete }
  get recordedResult() { return this.recorded }

  captureTape(): SoloTape | undefined {
    if (!this.inputs || this.ticks < 1 || this.ticks > soloMaxTicks) return
    // Any input still waiting for a tick falls outside this replay prefix.
    return { ticks: this.ticks, inputs: this.inputs.slice(0, this.inputs.length - this.commandsThisTick) }
  }

  input(message: SoloInput) {
    if (this.result || this.commandsThisTick >= maxInputsPerTick) return
    const command = normalizeInput(message)
    if (!command) return
    if (command.type === 'beginRematch') {
      if (this.ticks !== 0 || this.beganRematch || (command.bossMode !== 'normal' && !this.tutorialComplete)) return
      this.beganRematch = true
    }
    ++this.commandsThisTick
    if (this.inputs) {
      if (this.inputs.length >= maxTapeInputs || this.ticks >= soloMaxTicks) this.inputs = undefined
      else this.inputs.push([this.ticks, command])
    }
    if (command.type === 'beginRematch') this.run.beginSoloRematch(command.bossMode, command.revive)
    else if (command.type === 'position') this.run.updateReportedPosition(command.at)
    else this.run.handle(command)
  }

  step() {
    ++this.ticks
    this.commandsThisTick = 0
    this.run.tick(soloStep)
  }
}

function* replay(ticket: SoloTicket, raw: unknown, guidedFirstFight: boolean, reached: (run: SoloRun) => boolean):
  Generator<void, SoloRun | undefined> {
  const source = Array.isArray(raw) ? yield* decodeSoloTape(raw) : record(raw)
  if (!source) return
  const { ticks, inputs } = source
  if (!validTickCount(ticks) || !Array.isArray(inputs) || inputs.length > maxTapeInputs ||
    inputs.length > ticks * maxInputsPerTick) return

  const run = new SoloRun(ticket, () => {}, undefined, guidedFirstFight)
  let next = 0
  let beganRematch = false
  for (let tick = 0; tick < ticks; tick++) {
    let commands = 0
    while (next < inputs.length) {
      const pair: unknown = inputs[next]
      if (!Array.isArray(pair) || pair.length !== 2) return
      const [at, rawCommand] = pair
      if (typeof at !== 'number' || !Number.isInteger(at) || at < tick || at >= ticks) return
      if (at > tick) break
      const command = normalizeInput(rawCommand)
      if (!command || ++commands > maxInputsPerTick) return
      if (command.type === 'beginRematch') {
        if (tick !== 0 || beganRematch || (command.bossMode !== 'normal' && !run.tutorialComplete)) return
        beganRematch = true
      }
      run.input(command)
      ++next
    }
    run.step()
    if (reached(run)) return run.tickCount === ticks && next === inputs.length ? run : undefined
    if (run.result) return
    if (run.tickCount % replayStepsPerSlice === 0) yield
  }
}

export function* verifySoloRun(ticket: SoloTicket, raw: unknown, guidedFirstFight = ticket.guidedFirstFight ?? true):
  Generator<void, { reward: Rewards; tutorialComplete: boolean } | undefined> {
  const run = yield* replay(ticket, raw, guidedFirstFight, candidate => candidate.result !== undefined)
  if (run?.result) return { reward: run.result, tutorialComplete: run.tutorialComplete }
}

export function* verifySoloTutorial(ticket: SoloTicket, raw: unknown,
  guidedFirstFight = ticket.guidedFirstFight ?? true): Generator<void, boolean> {
  if (hasCompletedTutorial(ticket.profile)) return false
  const run = yield* replay(ticket, raw, guidedFirstFight, candidate => candidate.tutorialComplete)
  return run?.tutorialComplete === true
}
