import type { Weapon } from './rules'
import { tutorialTrailTexture } from './tutorialTrail'

const backfire = 'assets/Backfire/'

export const mobileTitleTexture = backfire + 'Hud/mobile-titles.png'
export const victoryStarTexturePath = backfire + 'Hud/victory-star-gradient.png'

export const hudImages = {
  logo: backfire + 'Hud/backfire-logo.png',
  loadingBar: backfire + 'Hud/loading-bar.png',
  continuePrompt: backfire + 'Hud/loading-continue-prompt.png',
  cardEffects: backfire + 'Cards/card-effects.png',
  pickerBanner: backfire + 'Hud/weapon-picker-gradient.png',
  progression: backfire + 'Hud/progression.png',
  coin: backfire + 'Hud/coin-gear.png',
  trophy: backfire + 'Hud/trophy-weathered.png',
  learnRing: backfire + 'Fx/ring.png',
  panel: backfire + 'Hud/defeat-plates.png',
  bossPortrait: backfire + 'Hud/defeat-warden-attack.png',
  weaponBadge: backfire + 'Hud/weapon-cooldown.png',
  ultimateBadge: backfire + 'Hud/ultimate-cooldown-gradient.png',
  vial: backfire + 'Hud/vial-pickup.png',
  speedBoost: backfire + 'Hud/speed-boost.png',
  dustFine: backfire + 'Fx/dust-rain-fine.png',
  dustWind: backfire + 'Fx/dust-rain-wind.png',
  dustNear: backfire + 'Fx/dust-rain-near.png',
  dustGlints: backfire + 'Fx/dust-wind-glints.png',
  reticle: backfire + 'Fx/reticle.png',
  tutorialControls: backfire + 'Hud/tutorial-controls.png'
} as const

export const hudWeaponRenders: Record<Weapon, string> = {
  flame: backfire + 'Cards/flame-render.png',
  ice: backfire + 'Cards/ice-render.png',
  rocket: backfire + 'Cards/rocket-render.png',
  tesla: backfire + 'Cards/tesla-render.png'
}

export const hudImagePaths = [...Object.values(hudImages), ...Object.values(hudWeaponRenders), tutorialTrailTexture]
