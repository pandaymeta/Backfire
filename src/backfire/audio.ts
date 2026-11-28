import { audioEventsSystem, AudioSource, engine, Entity, MediaState, Transform } from '@dcl/sdk/ecs'
import { clamp01, isFight, isSelection, phaseStage, type Phase } from './rules'

const audioFolder = 'assets/Backfire/Audio/'
export const introTransitionCue = 'spaceEngine_001'
const engineLoopClip = audioFolder + 'spaceEngine_003-loop.ogg'
const engineLoopGain = 0.17

const uiCues = {
  click: { path: audioFolder + 'ui-click.ogg', volume: 1 },
  cardHover: { path: audioFolder + 'card-hover.ogg', volume: 1 },
  victoryReveal: { path: audioFolder + 'warden-hud-victory.ogg', volume: 1, voiceSeconds: 1.362 },
  defeatReveal: { path: audioFolder + 'warden-hud-defeat.ogg', volume: 1, voiceSeconds: 1.122 }
}
export type UiCue = keyof typeof uiCues
const ultimateImpacts = ['impact-flame-ultimate', 'impact-ice-ultimate', 'impact-rocket-ultimate', 'impact-tesla-ultimate']
const cryoCues = new Map([
  ['fire-ice', 'cryo-water-stream.ogg'],
  ['impact-ice', 'cryo-water-splash.ogg'],
  ['impact-ice-ultimate', 'cryo-water-splash-ultimate.ogg']
])
const wardenCues = new Map([
  ['warden-stomp', 'warden-cast-iron-contact.ogg'],
  ['warden-armor-equip', 'warden-iron-equip.ogg'],
  ['warden-break', 'warden-frame-break.ogg'],
  ['warden-armor-drop', 'warden-heavy-armor-drop.ogg'],
  ['warden-collapse', 'warden-final-destruction.ogg'],
  ['warden-hit-crack', 'warden-iron-hit.ogg'],
  ['warden-iron-glance', 'warden-iron-glance.ogg']
])
const compressedCues = new Set([
  introTransitionCue, 'card-flick', 'card-land', 'card-spin', 'card-reveal', 'equip-latch', 'warden-step',
  'weak-open', 'weak-hit', 'rocket-heavy', 'ice-break', 'burn-tail', 'burn-tail-short',
  'volt-tail', 'volt-tail-short', 'pickup-coin', 'pickup-heart', 'pickup-speed', 'pickup-vial',
  'charge-ready', 'dash-grit', 'ui-result-star', 'upgrade-done',
  'fire-flame', 'fire-rocket', 'fire-rocket-ultimate', 'fire-tesla',
  'impact-flame', 'impact-rocket', 'impact-rocket-heavy', 'impact-tesla',
  ...ultimateImpacts
])

export function audioCueUrl(name: string) {
  return audioFolder + (wardenCues.get(name) ?? cryoCues.get(name) ?? name + (compressedCues.has(name) ? '.ogg' : '.wav'))
}

export function isAttackWarning(name: string) {
  return name === 'warn'
}

const voiceClip = audioFolder + 'warden-story-intro.ogg'
const voiceFallbackSeconds = 6.48
const introPlaybackGrace = 0.22
const introSubtitleEnd = 4.55
export const introTransitionSeconds = 4.65
const voiceLevel = 1
const voiceFadeSeconds = 0.12
const storyLines = {
  reforgeTwo: { path: audioFolder + 'warden-story-reforge-two.ogg', duration: 3.16 },
  reforgeThree: { path: audioFolder + 'warden-story-reforge-three.ogg', duration: 3.02 },
  defeat: { path: audioFolder + 'warden-story-defeat.ogg', duration: 4.42 },
  victory: { path: audioFolder + 'warden-story-victory.ogg', duration: 4.36 },
  rematch: { path: audioFolder + 'warden-story-rematch.ogg', duration: 4.49 }
}
type StoryCue = keyof typeof storyLines
const scoreClips = ['arena-drums-phase-1.ogg', 'arena-drums-phase-2.ogg', 'arena-drums-phase-3.ogg']
  .map(name => audioFolder + name)
export const arenaAudioAssets = [
  engineLoopClip, voiceClip, ...Object.values(storyLines).map(line => line.path), ...scoreClips,
  ...Object.values(uiCues).map(cue => cue.path),
  ...Array.from(compressedCues, audioCueUrl),
  ...Array.from(wardenCues.keys(), audioCueUrl),
  ...Array.from(cryoCues.keys(), audioCueUrl),
  ...['burst', 'defeat', 'dodge', 'fly', 'hurt', 'ice', 'player-land', 'victory', 'warn'].map(audioCueUrl)
]
const mixInterval = 0.05
const scoreByStage = [0.73, 0.82, 0.89]
const warningScoreGain = [0.84, 0.84, 0.62]
const intermissionScoreGain = 0.78
const selectionScoreGain = 0.5
const storyScoreGain = 0.53
const scoreCrossfadeRate = 4
const scoreDuckRate = 14

type Bed = { entity: Entity; path?: string; level: number }

export class ArenaAudio {
  private readonly voice = engine.addEntity()
  private readonly engineLoop = engine.addEntity()
  private readonly scoreBeds = [this.createBed(), this.createBed()] as const
  private readonly uiSources: Partial<Record<UiCue, Entity>> = {}
  private loadingScreenVisible = false
  private engineLoopPlaying = false
  private hudVoiceRemaining = 0
  private scoreSlot = 0
  private introVoice?: { elapsed: number; started: boolean; finished: boolean }
  private voiceFading?: number
  private storyVoice?: { cue: StoryCue; remaining: number }
  private duckSeconds = 0
  private timeSinceMix = 0

  constructor() {
    Transform.create(this.voice)
    Transform.create(this.engineLoop)
  }

  setLoadingScreenVisible(visible: boolean) {
    if (visible === this.loadingScreenVisible) return
    this.loadingScreenVisible = visible
    this.updateEngineLoop()
  }

  playUi(cue: UiCue) {
    const sound = uiCues[cue]
    const { path, volume } = sound
    if ('voiceSeconds' in sound) this.hudVoiceRemaining = sound.voiceSeconds
    const existing = this.uiSources[cue]
    if (existing !== undefined) {
      AudioSource.playSound(existing, path)
    } else {
      const entity = engine.addEntity()
      this.uiSources[cue] = entity
      Transform.create(entity)
      AudioSource.create(entity, { audioClipUrl: path, playing: true, loop: false, global: true, volume })
    }
  }

  startIntro() {
    this.stopStoryVoice()
    const voice = { elapsed: 0, started: false, finished: false }
    this.introVoice = voice
    this.voiceFading = undefined
    this.loadingScreenVisible = false
    this.updateEngineLoop()
    AudioSource.createOrReplace(this.voice, {
      audioClipUrl: voiceClip, playing: true, currentTime: 0, loop: false, global: true, volume: voiceLevel
    })
    audioEventsSystem.registerAudioEventsEntity(this.voice, ({ state }) => {
      if (this.introVoice !== voice) return
      if (state === MediaState.MS_PLAYING && !voice.started) {
        voice.started = true
        voice.elapsed = 0
      } else if (voice.started && state === MediaState.MS_READY) {
        voice.finished = true
      }
    })
  }

  get introVoiceFinished() {
    const voice = this.introVoice
    // A muted client or unavailable audio still advances the cinematic after the clip's duration.
    return voice !== undefined && (voice.finished || voice.elapsed >= voiceFallbackSeconds)
  }

  get introVoiceStarted() {
    const voice = this.introVoice
    return voice !== undefined && (voice.started || voice.elapsed >= introPlaybackGrace)
  }

  get introSubtitle() {
    const voice = this.introVoice
    if (!voice || this.introVoiceFinished || voice.elapsed >= introSubtitleEnd) return
    return 'Another trash is about to be burned.'
  }

  leaveIntro() {
    const voice = this.introVoice
    if (!voice) return
    this.introVoice = undefined
    audioEventsSystem.removeAudioEventsEntity(this.voice)
    if (!voice.finished && AudioSource.getOrNull(this.voice)?.playing) this.voiceFading = 0
  }

  get rematchVoicePlaying() {
    return this.storyVoice?.cue === 'rematch'
  }

  playStoryVoice(cue: StoryCue) {
    const line = storyLines[cue]
    this.voiceFading = undefined
    this.storyVoice = { cue, remaining: line.duration }
    this.timeSinceMix = Math.max(this.timeSinceMix, mixInterval)
    AudioSource.createOrReplace(this.voice, {
      audioClipUrl: line.path, playing: true, currentTime: 0, loop: false, global: true, volume: voiceLevel
    })
    return line.duration
  }

  stopStoryVoice() {
    if (!this.storyVoice) return
    this.storyVoice = undefined
    AudioSource.stopSound(this.voice)
  }

  cue(name: string) {
    if (!isAttackWarning(name)) return
    this.duckSeconds = 0.30
    this.timeSinceMix = Math.max(this.timeSinceMix, mixInterval)
  }

  update(dt: number, phase?: Phase, returningIntroFinished = false) {
    if (phase !== 'INTRO') this.leaveIntro()
    else if (this.introVoice) this.introVoice.elapsed += dt
    if (this.voiceFading !== undefined) {
      this.voiceFading += dt
      const gain = 1 - clamp01(this.voiceFading / voiceFadeSeconds)
      if (gain > 0) AudioSource.getMutable(this.voice).volume = voiceLevel * gain
      else {
        AudioSource.stopSound(this.voice)
        this.voiceFading = undefined
      }
    }
    if (this.storyVoice) {
      this.storyVoice.remaining -= dt
      if (this.storyVoice.remaining <= 0) this.stopStoryVoice()
    }
    this.updateEngineLoop()
    this.hudVoiceRemaining = Math.max(0, this.hudVoiceRemaining - dt)
    this.duckSeconds = Math.max(0, this.duckSeconds - dt)
    this.timeSinceMix += dt
    if (this.timeSinceMix < mixInterval) return
    const interval = this.timeSinceMix
    this.timeSinceMix = 0

    const fighting = phase !== undefined && isFight(phase)
    const selecting = phase !== undefined && isSelection(phase)
    const welcome = phase === 'INTRO' && returningIntroFinished
    const intermission = selecting || welcome || phase === 'REFORGE' || phase === 'REFORGE_3'
    const stage = phase === undefined ? 1 : phaseStage(phase)
    // Keep the previous phase's loop playing until the next fight starts.
    const scoreIndex = intermission ? Math.max(0, stage - 2) : stage - 1
    const track = fighting || intermission ? scoreClips[scoreIndex] : undefined
    const phaseGain = selecting || welcome ? selectionScoreGain : intermission ? intermissionScoreGain : 1
    const duck = this.storyVoice ? storyScoreGain
      : this.duckSeconds > 0 ? warningScoreGain[scoreIndex] : 1
    const score = track ? scoreByStage[scoreIndex] * phaseGain * duck : 0
    const current = this.scoreBeds[this.scoreSlot]
    if (track && current.level > 0 && current.path !== track) this.scoreSlot = 1 - this.scoreSlot
    this.mix(this.scoreBeds[this.scoreSlot], score, interval, track)
    this.mix(this.scoreBeds[1 - this.scoreSlot], 0, interval, undefined, track ? scoreCrossfadeRate : scoreDuckRate)
  }

  private updateEngineLoop() {
    const playing = this.loadingScreenVisible || this.introVoice !== undefined || this.storyVoice !== undefined ||
      this.voiceFading !== undefined || this.hudVoiceRemaining > 0
    if (playing === this.engineLoopPlaying) return
    this.engineLoopPlaying = playing
    if (playing) AudioSource.createOrReplace(this.engineLoop, {
      audioClipUrl: engineLoopClip, playing: true, loop: true, global: true, volume: engineLoopGain, currentTime: 0
    })
    else AudioSource.stopSound(this.engineLoop)
  }

  private createBed(): Bed {
    const entity = engine.addEntity()
    Transform.create(entity)
    return { entity, level: 0 }
  }

  private mix(bed: Bed, target: number, dt: number, path = bed.path, releaseRate = scoreDuckRate) {
    if (!path || (target === 0 && bed.level === 0)) return
    const current = path === bed.path ? bed.level : 0
    const rate = target < current ? releaseRate : scoreCrossfadeRate
    const level = Math.abs(target - current) < 0.008
      ? target : current + (target - current) * (1 - Math.exp(-dt * rate))
    if (level === 0) {
      AudioSource.stopSound(bed.entity)
    } else if (current === 0) {
      AudioSource.createOrReplace(bed.entity, {
        audioClipUrl: path, global: true, loop: true, playing: true, volume: level, currentTime: 0
      })
    } else if (level !== bed.level) {
      AudioSource.getMutable(bed.entity).volume = level
    }
    bed.path = path
    bed.level = level
  }
}
