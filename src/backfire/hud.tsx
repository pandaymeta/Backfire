import ReactEcs, { ReactEcsRenderer, UiEntity } from '@dcl/sdk/react-ecs'
import { engine, Transform, UiCanvasInformation } from '@dcl/sdk/ecs'
import { Color4, Vector3 } from '@dcl/sdk/math'
import { getPlatform, isMobile } from '@dcl/sdk/platform'
import { reticleTints } from './aim'
import {
  resultStarDropSeconds, resultStarImpactAt, resultStarSettleSeconds, type Encounter, type PickupFlight
} from './encounter'
import { hudImages, hudWeaponRenders, mobileTitleTexture, victoryStarTexturePath } from './hudAssets'
import { unnamedPlayer } from './playerName'
import { tutorialTrailColor, tutorialTrailTexture } from './tutorialTrail'
import { bossModes, cardDealTiming, clamp01, weapons, type Stage, type Weapon } from './rules'
import {
  awardedStars, bossStarMultipliers, leaderboardLimit, pickupFlightSeconds, pickupPulseSeconds, playerStats,
  rewardRevealSeconds, speedBoostScale, speedBoostSeconds, statRailSegments, upgradeCosts, type Standing
} from './progression'

const white = Color4.create(0.98, 0.95, 0.92, 1)
const gold = Color4.create(1, 0.76, 0.28, 1)
const muted = Color4.create(0.73, 0.71, 0.72, 1)
const ink = Color4.create(0.05, 0.035, 0.06, 0.90)
const modalBackdrop = Color4.create(0, 0, 0, 0.94)
const mobileModalBackdrop = Color4.create(0, 0, 0, 0.55)
const hudTextShadow = Color4.create(0.07, 0.025, 0.015, 0.86)
const letterboxBlack = Color4.Black()
const letterboxFraction = 0.19
const cardBackColor = Color4.create(0.53, 0.115, 0.13, 1)
const center = 'middle-center' as const
const hudFont = 'assets/Backfire/Fonts/Montserrat-BlackItalic-Clean.ttf'
type HudTextAlign = 'middle-center' | 'middle-left' | 'middle-right'

function hudText(value: string, fontSize: number, color = white, textAlign: HudTextAlign = center) {
  return { value, fontSize, color, textAlign, textWrap: 'nowrap', font: 'sans-serif', fontSrc: hudFont } as const
}
const absolute = (left: number, top: number, width: number, height: number, blocks = false) => ({
  positionType: 'absolute' as const, position: { left, top }, width, height,
  pointerFilter: (blocks ? 'block' : 'none') as 'block' | 'none'
})

function layout() {
  const dimensions = UiCanvasInformation.getOrNull(engine.RootEntity)
  // React ECS overrides a 16:9 virtual canvas to 1600×720 on mobile.
  const mobile = isMobile()
  const referenceWidth = mobile ? 1600 : 1920
  const referenceHeight = mobile ? 720 : 1080
  const pixelsWide = dimensions?.width || referenceWidth
  const pixelsHigh = dimensions?.height || referenceHeight
  const pixelScale = Math.min(pixelsWide / referenceWidth, pixelsHigh / referenceHeight)
  const w = pixelsWide / pixelScale
  const h = pixelsHigh / pixelScale
  if (!mobile) return { w, h, pixelScale, scale: Math.min(w / 1440, h / 900, 1.22) }

  const inset = dimensions?.screenInsetArea
  const safeX = Math.max(inset?.left ?? 0, inset?.right ?? 0) / pixelScale
  const safeY = Math.max(inset?.top ?? 0, inset?.bottom ?? 0) / pixelScale
  const scale = Math.max(0.25, Math.min((w - 2 * safeX) / 1180, (h - 2 * safeY) / 760, 1))
  return { w, h, pixelScale, scale }
}

function text(value: string, x: number, y: number, w: number, h: number, size: number, color = white,
  textAlign: HudTextAlign = center) {
  return <UiEntity uiTransform={absolute(x, y, w, h)} uiText={hudText(value, size, color, textAlign)} />
}

function shadowedText(value: string, x: number, y: number, w: number, h: number, size: number, color = white,
  textAlign: HudTextAlign = center, shadowScale = 1) {
  const shadow = color.a === 1 ? hudTextShadow : { ...hudTextShadow, a: hudTextShadow.a * color.a }
  // Keep sizing markup in the shadow but use one color for the full silhouette.
  const shadowValue = value.replace(/<\/?color(?:=[^>]*)?>/gi, '')
  return <UiEntity uiTransform={absolute(x, y, w, h)}>
    {text(shadowValue, size * 0.045 * shadowScale, size * 0.075 * shadowScale, w, h, size, shadow, textAlign)}
    {text(value, 0, 0, w, h, size, color, textAlign)}
  </UiEntity>
}

function rect(left: number, top: number, w: number, h: number, color: Color4) {
  return <UiEntity uiTransform={absolute(left, top, w, h)} uiBackground={{ color }} />
}


const cardWidth = 344, cardHeight = 496
const cardFlightSeconds = 0.48
const cardHoverInSeconds = 0.10
const cardHoverOutSeconds = 0.07
const weaponStatLabels = ['DAMAGE', 'COOLDOWN', 'RANGE'] as const
const gunRenderAspect = 704 / 444
const cardEffects = { src: hudImages.cardEffects, wrapMode: 'clamp', filterMode: 'bi-linear' } as const
const cardEffectsHeight = 288
const weaponPickerGradient = { src: hudImages.pickerBanner,
  wrapMode: 'clamp', filterMode: 'bi-linear' } as const
const weaponPickerGradientFrames = Array.from({ length: 24 }, (_, frame) =>
  atlas((frame % 4) * 256, Math.floor(frame / 4) * 48, 256, 48, 1024, 512))
const weaponPickerRestFrame = 18
const pickerShadowLayers = [
  { x: 6, y: 13, spread: 11, color: Color4.create(0, 0, 0, 0.15) },
  { x: 5, y: 10, spread: 6, color: Color4.create(0, 0, 0, 0.24) },
  { x: 4, y: 8, spread: 2, color: Color4.create(0, 0, 0, 0.47) }
]
const cardStatFill = Color4.create(0.075, 0.054, 0.071, 1)
const cardStatLabel = Color4.create(0.84, 0.79, 0.76, 1)
const cardRule = Color4.create(0.72, 0.56, 0.44, 0.30)
const cardRadius = 15
const cardRim = 6
const cardFaceStaggerSeconds = 0.85
const cardRimStaggerSeconds = 1.15
const cardSpectra = {
  flame: cardSpectrum(0),
  ice: cardSpectrum(8),
  rocket: cardSpectrum(16),
  tesla: cardSpectrum(24)
}

function cardSpectrum(row: number) {
  return {
    face: cardGradientSweep(6, row + 2, 0.35, 0.54),
    outline: cardGradientSweep(4, row + 6, 0.59, -0.39)
  }
}

// The original palettes repeat across the atlas, so the diagonal sweep wraps without a color jump.
function cardGradientSweep(seconds: number, row: number, across: number, down: number) {
  const v = 1 - row / cardEffectsHeight
  return (time: number) => {
    const phase = (time % seconds) / seconds
    const left = (0.5 + 256 * (phase - Math.min(0, down))) / 512
    const right = left + across / 2
    return [left + down / 2, v, left, v, right, v, right + down / 2, v]
  }
}

function gradientSurface(width: number, height: number, radius: number, rimX: number, rimY: number,
  faceUvs: number[], outlineUvs: number[]) {
  const innerWidth = width - 2 * rimX, innerHeight = height - 2 * rimY
  // Clip the border and face separately so the two sweeps meet at the rounded corners.
  return <UiEntity key="surface" uiTransform={{
    ...absolute(0, 0, width, height), borderRadius: radius, overflow: 'hidden'
  }}>
    <UiEntity uiTransform={absolute(0, 0, width, height)}
      uiBackground={{ texture: cardEffects, textureMode: 'stretch', uvs: outlineUvs }} />
    <UiEntity uiTransform={{ ...absolute(rimX, rimY, innerWidth, innerHeight),
      borderRadius: radius - rimX, overflow: 'hidden' }}>
      <UiEntity uiTransform={absolute(0, 0, innerWidth, innerHeight)}
        uiBackground={{ texture: cardEffects, textureMode: 'stretch', uvs: faceUvs }} />
    </UiEntity>
  </UiEntity>
}

function cardBack(s: number, squeeze: number, showLogo: boolean) {
  const width = cardWidth * s * squeeze, height = cardHeight * s
  const logoWidth = 234 * s * squeeze, logoHeight = 234 * s / 4
  return <UiEntity key="back" uiTransform={{
    ...absolute(0, 0, width, height), borderRadius: cardRadius * s * squeeze, overflow: 'hidden'
  }} uiBackground={{ color: cardBackColor }}>
    {showLogo ? <UiEntity uiTransform={absolute((width - logoWidth) / 2, (height - logoHeight) / 2, logoWidth, logoHeight)}
      uiBackground={{ texture: { src: hudImages.logo }, textureMode: 'stretch' }} /> : null}
  </UiEntity>
}

const cardRaySize = 364
const cardRayUvs = atlas(166, 70, 180, 180, 512, cardEffectsHeight)

function statValues(stats: ReturnType<typeof playerStats>) {
  return [stats.burstDamage.toFixed(2), stats.cooldown.toFixed(2) + ' s', stats.range.toFixed(1) + ' m']
}

function scaledText(value: string, x: number, y: number, w: number, h: number, baseSize: number, fontScale: number,
  color: Color4, align: HudTextAlign) {
  // Keep the original SDK font size at rest. Relative sizing retains Explorer's canvas scaling.
  const targetSize = Math.max(1, Math.floor(baseSize)) * fontScale
  const fontSize = Math.round(targetSize)
  const label = fontSize === targetSize ? value : `<size=${(100 * targetSize / fontSize).toFixed(2)}%>${value}</size>`
  return shadowedText(label, x, y, w, h, fontSize, color, align, targetSize / fontSize)
}

function cardStats(stats: ReturnType<typeof playerStats>, accent: Color4, baseUnit: number, hoverScale: number) {
  const s = baseUnit * hoverScale
  return <UiEntity uiTransform={{ ...absolute(16 * s, 340 * s, 312 * s, 138 * s), borderRadius: 11 * s }}
    uiBackground={{ color: cardStatFill }}>
    {statValues(stats).map((value, row) => (
      <UiEntity key={weaponStatLabels[row]} uiTransform={absolute(13 * s, (10 + row * 39) * s, 286 * s, 38 * s)}>
        {scaledText(weaponStatLabels[row], 0, 0, 112 * s, 38 * s, 15 * baseUnit, hoverScale, cardStatLabel, 'middle-left')}
        {rail(114 * s, 12 * s, 100 * s, 14 * s, stats.bars[row], accent)}
        {scaledText(value, 215 * s, 0, 71 * s, 38 * s, 18 * baseUnit, hoverScale, white, 'middle-right')}
        {row < weaponStatLabels.length - 1 ? rect(0, 38 * s, 286 * s, s, cardRule) : null}
      </UiEntity>
    ))}
  </UiEntity>
}

function slantedBanner(x: number, y: number, width: number, height: number, time: number | undefined,
  ...labels: ReactEcs.JSX.Element[]) {
  const frames = weaponPickerGradientFrames
  const phase = time === undefined ? weaponPickerRestFrame : time * frames.length / 6
  const frame = Math.floor(phase)
  const blend = phase - frame
  return <UiEntity uiTransform={absolute(x, y, width, height)}
    uiBackground={{ texture: weaponPickerGradient, textureMode: 'stretch', uvs: frames[frame % frames.length] }}>
    {blend > 0 ? <UiEntity uiTransform={{ ...absolute(0, 0, width, height), opacity: blend }}
      uiBackground={{ texture: weaponPickerGradient, textureMode: 'stretch', uvs: frames[(frame + 1) % frames.length] }} /> : null}
    {labels}
  </UiEntity>
}

function pickerShadow(width: number, height: number, s: number, shape: 'card' | 'banner', squeeze = 1) {
  return pickerShadowLayers.map(({ x, y, spread, color }, i) => {
    const spreadX = spread * s * squeeze, spreadY = spread * s
    const bounds = absolute(x * s * squeeze - spreadX, y * s - spreadY, width + 2 * spreadX, height + 2 * spreadY)
    return shape === 'card' ? <UiEntity key={i}
      uiTransform={{ ...bounds, borderRadius: cardRadius * s * squeeze + spreadX }} uiBackground={{ color }} /> :
      <UiEntity key={i} uiTransform={bounds} uiBackground={{ color,
        texture: weaponPickerGradient, textureMode: 'stretch', uvs: weaponPickerGradientFrames[weaponPickerRestFrame]
      }} />
  })
}

function weaponPickerHeading(x: number, y: number, width: number, s: number, titleReady: boolean) {
  const height = 108 * s
  return <UiEntity uiTransform={absolute(x, y, width, height)}>
    {pickerShadow(width, height, s, 'banner')}
    {slantedBanner(0, 0, width, height, undefined,
      titleReady ? mobileTitle('CHOOSE YOUR WEAPON', 0, 11 * s, width, 46 * s, 33 * s)
        : shadowedText('CHOOSE YOUR WEAPON', 0, 11 * s, width, 46 * s, 35 * s, gold),
      shadowedText('The boss will take the other two.', 0, 57 * s, width, 37 * s, 24 * s))}
  </UiEntity>
}

type CardHover = { slot?: number; at: number; from: number[] }

function cardHoverAmount(hover: CardHover, slot: number, time: number) {
  const target = hover.slot === slot ? 1 : 0
  const duration = target ? cardHoverInSeconds : cardHoverOutSeconds
  const t = clamp01((time - hover.at) / duration)
  const eased = 1 - (1 - t) ** 2
  return hover.from[slot] + (target - hover.from[slot]) * eased
}

function CardPicker({ game, width, height, s }: { game: Encounter; width: number; height: number; s: number }) {
  const [hover, setHover] = ReactEcs.useState<CardHover>(() => ({ at: game.uiTime, from: game.cards.map(() => 0) }))
  function updateHover(slot: number, entered: boolean) {
    const at = game.uiTime
    setHover(previous => {
      if (entered === (previous.slot === slot)) return previous
      return {
        slot: entered ? slot : undefined,
        at,
        from: game.cards.map((_, i) => cardHoverAmount(previous, i, at))
      }
    })
  }

  const cardScale = 0.91 * s
  const mobile = isMobile()
  const cardW = cardWidth * cardScale, cardH = cardHeight * cardScale, stride = cardW + (mobile ? 26 : 49) * s
  const firstY = (height - cardH) / 2 + 38 * s
  const headingWidth = 612 * s
  const flight = game.flight
  const flightProgress = flight ? clamp01(game.cardFlightAge / cardFlightSeconds) : 0
  const dim = mobile ? mobileModalBackdrop : modalBackdrop
  const backdrop = flight ? { ...dim, a: dim.a * (1 - flightProgress) } : dim
  const dealAge = game.cardDealAge
  const dealt = dealAge >= cardDealTiming(game.cards.length - 1).end
  const canChoose = !flight && dealt

  return (
    <UiEntity uiTransform={absolute(0, 0, width, height, true)} uiBackground={{ color: backdrop }}>
      {dealt && flightProgress < 0.16
        ? weaponPickerHeading((width - headingWidth) / 2, firstY - 143 * s, headingWidth, s,
          mobile && game.startupImageReady(mobileTitleTexture)) : null}
      {game.cards.map((weapon, i) => {
        const { turns, start, spinSeconds } = cardDealTiming(i)
        const spin = clamp01((dealAge - start) / spinSeconds)
        const rotation = (turns + 0.5) * (0.65 * spin + 0.35 * spin * spin * (3 - 2 * spin))
        const facing = Math.cos(rotation * 2 * Math.PI)
        const squeeze = Math.max(0.035, Math.abs(facing))
        const faceUp = rotation >= turns + 0.25
        const detailOpacity = clamp01((squeeze - 0.91) / 0.09)
        const hoverAmount = mobile ? 0 : cardHoverAmount(hover, i, game.uiTime)
        const sheenAge = mobile ? 0 : dealAge
        const motionScale = flight ? Math.max(0.08, 1 - flightProgress ** 1.35 * 0.91) : 1
        const baseUnit = cardScale * motionScale
        const hoverScale = 1 + 0.08 * hoverAmount
        const unit = baseUnit * hoverScale
        const startX = width / 2 + (i - 1) * stride
        const startY = firstY + cardH / 2 - 8 * s * hoverAmount
        const destination = flight?.slots[i]
        const t = flightProgress * flightProgress
        const x = destination ? startX + (destination.x * width - startX) * t : startX
        const y = destination ? startY + (destination.y * height - startY) * t - Math.sin(flightProgress * Math.PI) * 62 * s : startY
        const fullWidth = cardWidth * unit
        const dw = fullWidth * squeeze, dh = cardHeight * unit
        const opacity = flight ? 1 - flightProgress ** 4 : 1
        if (flight && opacity < 0.005) return null
        const level = game.progress.profile.levels[weapon]
        const accent = cardTint(weapon)
        const { face, outline } = cardSpectra[weapon]

        return (
          <UiEntity key={weapon + ':' + level} uiTransform={{
            ...absolute(x - dw / 2, y - dh / 2, dw, dh, canChoose), opacity
          }}
            onMouseEnter={canChoose && !mobile ? () => {
              updateHover(i, true)
              game.playUiSound('cardHover')
            } : undefined}
            onMouseLeave={canChoose && !mobile ? () => updateHover(i, false) : undefined}
            onMouseUp={canChoose ? () => game.equip(i) : undefined}>
            {pickerShadow(dw, dh, unit, 'card', squeeze)}
            <UiEntity uiTransform={{ ...absolute(0, 0, dw, dh), overflow: 'hidden' }}>
              {faceUp ? [
                gradientSurface(dw, dh, cardRadius * unit * squeeze, cardRim * unit * squeeze, cardRim * unit,
                  face(sheenAge + i * cardFaceStaggerSeconds), outline(sheenAge + i * cardRimStaggerSeconds)),
                <UiEntity key="rays" uiTransform={{
                  ...absolute((cardWidth - cardRaySize) / 2 * unit * squeeze, (208 - cardRaySize / 2) * unit,
                    cardRaySize * unit * squeeze, cardRaySize * unit), opacity: 0.68
                }} uiBackground={{ texture: cardEffects, textureMode: 'stretch', color: accent, uvs: cardRayUvs }} />,
                <UiEntity key="weapon" uiTransform={absolute(18 * unit * squeeze, 111 * unit, 308 * unit * squeeze,
                  308 / gunRenderAspect * unit)} uiBackground={{ texture: cardTexture(weapon), textureMode: 'stretch' }} />,
                detailOpacity > 0 ? <UiEntity key="details" uiTransform={{
                  ...absolute((dw - fullWidth) / 2, 0, fullWidth, dh), opacity: detailOpacity
                }}>
                  {scaledText(weapons[weapon].title.toUpperCase(), 22 * unit, 26 * unit, 300 * unit, 44 * unit,
                    28 * baseUnit, hoverScale, white, 'middle-left')}
                  {rect(22 * unit, 77 * unit, 300 * unit, unit, cardRule)}
                  {rect(22 * unit, 76 * unit, 48 * unit, 3 * unit, accent)}
                  {cardStats(game.stats(weapon), accent, baseUnit, hoverScale)}
                </UiEntity> : null
              ] : cardBack(unit, squeeze, facing >= 0)}
            </UiEntity>
          </UiEntity>
        )
      })}
    </UiEntity>
  )
}

const roundTitleLabels = ['ROUND 1', 'ROUND 2', 'FINAL ROUND'] as const
const roundTitleSeconds = 1.6
const roundTitleEnterSeconds = 0.19
const roundTitleExitSeconds = 0.23
const roundTitleColor = Color4.create(1, 0.89, 0.64, 1)
const roundTitleTrail = [
  { delay: 0.084, opacity: 0.07 },
  { delay: 0.056, opacity: 0.15 },
  { delay: 0.028, opacity: 0.29 }
] as const

function RoundTitle({ game, flightAt, w, h, s }: { game: Encounter; flightAt: number; w: number; h: number; s: number }) {
  const [startsAt] = ReactEcs.useState(() => game.uiTime + cardFlightSeconds - (game.now - flightAt))
  const elapsed = game.uiTime - startsAt
  if (elapsed < 0 || elapsed >= roundTitleSeconds + roundTitleTrail[0].delay) return null

  const mobile = isMobile()
  const width = mobile ? Math.min(930 * s, w * 0.72) : Math.min(1360 * s, w * 0.89)
  const size = Math.min((mobile ? 94 : 156) * s, width / 8)
  const height = size * 1.4
  const y = (h - height) / 2
  const label = roundTitleLabels[game.stage - 1]
  const position = (time: number) => {
    const enter = clamp01(time / roundTitleEnterSeconds)
    const exit = clamp01((time - (roundTitleSeconds - roundTitleExitSeconds)) / roundTitleExitSeconds)
    return (w - width) / 2 + (exit ** 3 - (1 - enter) ** 3) * (w + width) / 2
  }
  if (mobile) {
    if (elapsed >= roundTitleSeconds) return null
    const fadeIn = clamp01(elapsed / roundTitleEnterSeconds)
    const fadeOut = clamp01((roundTitleSeconds - elapsed) / roundTitleExitSeconds)
    const x = (w - width) / 2
    return <UiEntity uiTransform={{ ...absolute(0, 0, w, h), opacity: Math.min(fadeIn, fadeOut) }}>
      {game.startupImageReady(mobileTitleTexture)
        ? mobileTitle(label, x, y, width, height, size)
        : shadowedText(label, x, y, width, height, size, roundTitleColor)}
    </UiEntity>
  }

  const x = position(elapsed)
  const visible = elapsed < roundTitleSeconds
  return <UiEntity uiTransform={{ ...absolute(0, 0, w, h), overflow: 'hidden' }}>
    {roundTitleTrail.map(({ delay, opacity }) => {
      const pastX = position(elapsed - delay)
      const strength = opacity * clamp01((x - pastX) / (96 * s))
      if (pastX + width <= 0 || pastX >= w || strength < 0.01) return null
      return <UiEntity key={delay} uiTransform={{ ...absolute(pastX, y, width, height), opacity: strength }}
        uiText={hudText(label, size, gold)} />
    })}
    {visible ? text(label, x + size * 0.055, y + size * 0.075, width, height, size, hudTextShadow) : null}
    {visible ? text(label, x, y, width, height, size, roundTitleColor) : null}
  </UiEntity>
}

function roundTitle(game: Encounter, w: number, h: number, s: number) {
  const flight = game.flight
  if (!flight || (!game.selecting && !game.combat) ||
    game.progress.starting || game.progress.menu) return null
  return <RoundTitle game={game} flightAt={flight.when} w={w} h={h} s={s} />
}

const roundBadgeRim = Color4.fromHexString('#9D6431')
const roundBadgeShadow = Color4.create(0.09, 0.055, 0.04, 0.93)
const roundBadgeHighlight = Color4.fromHexString('#FFE5A1')
const roundBadgeFace = Color4.fromHexString('#572B10')
const roundBadgeCheckInk = Color4.create(0.21, 0.095, 0.03, 1)
const roundCheckColumns = [2, 3, 4, 3, 2, 1, 0] as const

function RoundBadgeCheck({ time, size }: { time: number; size: number }) {
  const [landedAt] = ReactEcs.useState(time)
  const progress = clamp01((time - landedAt) / 0.28)
  const unit = size * (0.09 + 0.018 * Math.sin(Math.PI * progress))
  const x = (size - roundCheckColumns.length * unit) / 2
  const y = (size - 5.6 * unit) / 2
  return <UiEntity uiTransform={{ ...absolute(0, 0, size, size), opacity: clamp01(progress * 4) }}>
    {roundCheckColumns.map((offset, column) =>
      <UiEntity key={column} uiTransform={absolute(x + column * unit, y + offset * unit, unit, 1.6 * unit)}
        uiBackground={{ color: roundBadgeCheckInk }} />)}
  </UiEntity>
}

function roundBadges(game: Encounter, w: number, s: number, pixelScale: number) {
  if (game.progress.starting || game.progress.menu || game.phase === 'INTRO' || game.phase === 'READY') return null

  const completed = game.showResult && game.result?.won ? 3 : game.stage - 1
  const size = 48 * s, slot = 88 * s, gap = 18 * s
  const width = 3 * slot + 2 * gap
  const inset = (slot - size) / 2
  const safeTop = isMobile() ? (UiCanvasInformation.getOrNull(engine.RootEntity)?.screenInsetArea?.top ?? 0) / pixelScale : 0
  const pulse = 0.5 + 0.5 * Math.sin(game.uiTime * 5)
  const dotSize = (0.57 + 0.04 * pulse) * size
  const disc = (left: number, top: number, diameter: number, color: Color4) =>
    <UiEntity uiTransform={{ ...absolute(left, top, diameter, diameter), borderRadius: diameter / 2 }}
      uiBackground={{ color }} />

  return <UiEntity key="round-badges" uiTransform={absolute((w - width) / 2, safeTop + 24 * s, width, 80 * s)}>
    {rect(slot / 2, size / 2 + 2 * s, width - slot, 4 * s, roundBadgeShadow)}
    {rect(slot / 2, size / 2, width - slot, 2 * s, roundBadgeRim)}
    {([0, 1, 2] as const).map(i => {
      const cleared = i < completed
      const active = i === completed
      const lit = active || cleared
      return <UiEntity key={i} uiTransform={absolute(i * (slot + gap), 0, slot, 80 * s)}>
        <UiEntity uiTransform={absolute(inset, 0, size, size)}>
          {disc(2 * s, 3 * s, size, roundBadgeShadow)}
          {disc(0, 0, size, lit ? roundBadgeHighlight : roundBadgeRim)}
          {disc(2 * s, 2 * s, size - 4 * s, lit ? gold : roundBadgeFace)}
          {disc(5 * s, 5 * s, size - 10 * s, cleared ? gold : roundBadgeShadow)}
          {/* No parent borders: every layer and the symbol share the same exact center. */}
          {cleared ? <RoundBadgeCheck time={game.uiTime} size={size} /> : active ?
            disc((size - dotSize) / 2, (size - dotSize) / 2, dotSize, gold) :
            shadowedText(String(i + 1), 0, 0, size, size, 22 * s, roundBadgeRim)}
        </UiEntity>
        <UiEntity uiTransform={absolute(0, size + 6 * s, slot, 24 * s)}>
          {slantedButtonFace(slot, 24 * s, { left: 0.35, right: 0.35 }, active ? 'gold' : 'bronze', undefined, lit)}
          {shadowedText('ROUND ' + (i + 1), 0, 0, slot, 24 * s, 13 * s,
            lit ? roundTitleColor : roundBadgeRim)}
        </UiEntity>
      </UiEntity>
    })}
  </UiEntity>
}

const progressionTexture = { src: hudImages.progression, wrapMode: 'clamp', filterMode: 'bi-linear' } as const
const actionButtonPlate = { texture: progressionTexture, textureMode: 'stretch', uvs: atlas(0, 125, 240, 54), color: white } as const
const iconTextures = {
  coin: { src: hudImages.coin, wrapMode: 'clamp', filterMode: 'bi-linear' },
  trophy: { src: hudImages.trophy, wrapMode: 'clamp', filterMode: 'bi-linear' }
} as const
const darkText = Color4.create(0.09, 0.045, 0.02, 1)
type Icon = 'coin' | 'star' | 'trophy' | 'outline'
const iconX = { star: 64, outline: 192 } as const

function atlas(x: number, y: number, width: number, height: number, textureWidth = 256, textureHeight = 256) {
  const left = (x + 0.5) / textureWidth, right = (x + width - 0.5) / textureWidth
  const top = 1 - (y + 0.5) / textureHeight, bottom = 1 - (y + height - 0.5) / textureHeight
  return [left, bottom, left, top, right, top, right, bottom]
}

// These labels use the game's display typeface on clients that fall back to a system font.
const mobileTitleFrames = {
  'ROUND 1': [376, 73, 0],
  'ROUND 2': [390, 73, 100],
  'FINAL ROUND': [587, 73, 200],
  'YOU WIN': [398, 73, 300],
  'DEFEAT': [346, 70, 400],
  'CHOOSE YOUR WEAPON': [1030, 73, 500]
} as const

function mobileTitle(label: keyof typeof mobileTitleFrames, x: number, y: number, w: number, h: number, maxHeight: number) {
  const [textureWidth, textureHeight, row] = mobileTitleFrames[label]
  const height = Math.min(maxHeight, h, w * textureHeight / textureWidth)
  const width = height * textureWidth / textureHeight
  return <UiEntity uiTransform={absolute(x + (w - width) / 2, y + (h - height) / 2, width, height)}
    uiBackground={{ texture: { src: mobileTitleTexture }, textureMode: 'stretch',
      uvs: atlas(0, row, textureWidth, textureHeight, 1536, 704) }} />
}

function uiButtonEvents(game: Encounter, action: () => void, enabled = true, onHover?: () => void) {
  if (!enabled) return undefined
  return {
    onMouseEnter: onHover,
    onMouseUp: () => {
      game.playUiSound('click')
      action()
    }
  }
}

function icon(kind: Icon, left: number, top: number, size: number,
  events?: ReturnType<typeof uiButtonEvents>, opacity = 1, color?: Color4) {
  const standalone = kind === 'coin' || kind === 'trophy'
  return <UiEntity uiTransform={{ ...absolute(left, top, size, size, Boolean(events)), opacity }} {...events} uiBackground={{
    texture: standalone ? iconTextures[kind] : progressionTexture, textureMode: 'stretch', color,
    uvs: standalone ? undefined : atlas(iconX[kind], 0, 64, 64)
  }} />
}

function button(game: Encounter, label: string, x: number, y: number, w: number, h: number, action: () => void, enabled = true) {
  const labelSize = Math.min(h * 0.49, w / 9)
  return <UiEntity uiTransform={absolute(x, y, w, h, enabled)} {...uiButtonEvents(game, action, enabled)}
    uiBackground={enabled ? actionButtonPlate : { ...actionButtonPlate, color: muted }}>
    {text(label, 0, 0, w, h, labelSize, darkText)}
  </UiEntity>
}

const cornerIconDiameter = 58
const cornerIconSpacing = cornerIconDiameter + 6
const learnRingTexture = { src: hudImages.learnRing, wrapMode: 'clamp', filterMode: 'bi-linear' } as const

function cornerHud(w: number, h: number, s: number) {
  if (!isMobile()) return { x: w - 60 * s, y: Math.max(72 * s, h * 0.072) }
  const { pixelScale } = layout()
  const inset = UiCanvasInformation.getOrNull(engine.RootEntity)?.screenInsetArea
  return {
    x: w - (inset?.right ?? 0) / pixelScale - 50 * s,
    y: (inset?.top ?? 0) / pixelScale + 48 * s
  }
}

function cornerIcon(kind: 'coin' | 'trophy', left: number, top: number, size: number,
  events?: ReturnType<typeof uiButtonEvents>) {
  return <UiEntity uiTransform={absolute(left, top, size, size)}>
    <UiEntity uiTransform={absolute(size * 0.045, size * 0.075, size, size)}
      uiBackground={{ texture: iconTextures[kind], textureMode: 'stretch', color: hudTextShadow }} />
    {icon(kind, 0, 0, size, events)}
  </UiEntity>
}

function trophy(game: Encounter, w: number, h: number, s: number) {
  const { x, y } = cornerHud(w, h, s)
  const size = cornerIconDiameter * s
  const progress = game.progress
  return cornerIcon('trophy', x - size / 2, y + cornerIconSpacing * s - size / 2, size, uiButtonEvents(game, () => {
    if (progress.menu === 'leaderboard') progress.closeBoard()
    else progress.openBoard()
  }, !progress.buying && !game.learnOpen))
}

function hasTrophy(game: Encounter) {
  if (game.progress.starting) return false
  if (game.progress.menu || game.showWelcome || game.showResult) return true
  return game.selecting && !game.flight && game.cards.length === 3 &&
    game.cardDealAge >= cardDealTiming(game.cards.length - 1).end
}

function learnButton(game: Encounter, w: number, h: number, s: number, showTrophy: boolean) {
  const { x, y } = cornerHud(w, h, s)
  const hitSize = cornerIconDiameter * s
  const size = 42 * s
  const inset = (hitSize - size) / 2
  const top = y + cornerIconSpacing * (showTrophy ? 2 : 1) * s - hitSize / 2
  const color = game.learnOpen ? roundTitleColor : gold
  return <UiEntity uiTransform={absolute(x - hitSize / 2, top, hitSize, hitSize, true)}
    {...uiButtonEvents(game, () => game.toggleLearn())}>
    <UiEntity uiTransform={absolute(inset + size * 0.045, inset + size * 0.075, size, size)}
      uiBackground={{ texture: learnRingTexture, textureMode: 'stretch', color: hudTextShadow }} />
    <UiEntity uiTransform={absolute(inset, inset, size, size)}
      uiBackground={{ texture: learnRingTexture, textureMode: 'stretch', color }} />
    {shadowedText('i', inset, inset, size, size, 29 * s, color, center, 1.45)}
  </UiEntity>
}

const unfilledRailColor = Color4.create(0.3, 0.27, 0.34, 1)

function rail(x: number, y: number, w: number, h: number, amount: number, color: Color4) {
  const atlasSegments = 6, segmentPixels = 40
  const segmentWidth = w / statRailSegments
  const stripWidth = atlasSegments * segmentWidth
  const filled = Math.max(0, Math.min(statRailSegments, Math.round(amount)))
  const filledInStrip = Math.min(filled, atlasSegments)
  const lastFilled = filled > atlasSegments
  return <UiEntity uiTransform={absolute(x, y, w, h)}>
    <UiEntity uiTransform={absolute(0, 0, stripWidth, h)} uiBackground={{
      texture: progressionTexture, textureMode: 'stretch', uvs: atlas(0, 66, atlasSegments * segmentPixels, 24),
      color: unfilledRailColor
    }}>
      {filledInStrip > 0 ? <UiEntity uiTransform={absolute(0, 0, filledInStrip * segmentWidth, h)} uiBackground={{
        texture: progressionTexture, textureMode: 'stretch', uvs: atlas(0, 94, filledInStrip * segmentPixels, 24), color
      }} /> : null}
    </UiEntity>
    <UiEntity uiTransform={absolute(stripWidth, 0, segmentWidth, h)} uiBackground={{
      texture: progressionTexture, textureMode: 'stretch', uvs: atlas(0, lastFilled ? 94 : 66, segmentPixels, 24),
      color: lastFilled ? color : unfilledRailColor
    }} />
  </UiEntity>
}

function cardTint(weapon: Weapon) {
  const [r, g, b] = weapons[weapon].tint
  return Color4.create(r, g, b, 1)
}

function cardTexture(weapon: Weapon) {
  return { src: hudWeaponRenders[weapon], wrapMode: 'clamp', filterMode: 'bi-linear' } as const
}

function weaponFrame(weapon: Weapon, width: number, height: number, s: number, rim: number, time: number) {
  const { face, outline } = cardSpectra[weapon]
  return gradientSurface(width, height, 15 * s, rim * s, rim * s, face(time), outline(time))
}

function panel(w: number, h: number, width: number, height: number, children: ReactEcs.JSX.Element,
  surface?: ReactEcs.JSX.Element) {
  return <UiEntity uiTransform={absolute(0, 0, w, h, true)} uiBackground={{ color: isMobile() ? mobileModalBackdrop : modalBackdrop }}>
    <UiEntity uiTransform={absolute((w - width) / 2, (h - height) / 2, width, height)}
      uiBackground={surface ? undefined : { color: ink }}>
      {surface ?? rect(0, 0, width, 3, gold)}
      {children}
    </UiEntity>
  </UiEntity>
}

function inset(left: number, top: number, width: number, height: number, s: number,
  ...children: ReactEcs.JSX.Element[]) {
  return <UiEntity uiTransform={{ ...absolute(left, top, width, height), borderRadius: 11 * s }}
    uiBackground={{ color: cardStatFill }}>
    {children}
  </UiEntity>
}

const slantedPanelTexture = { src: hudImages.panel, wrapMode: 'clamp', filterMode: 'bi-linear' } as const
const slantedPanelUvs = atlas(0, 0, 512, 256, 512, 512)
const slantedPanelShadowUvs = atlas(0, 256, 512, 256, 512, 512)
const slantedPanelLeftCut = 0.161
const slantedPanelRightCut = 0.135

function trimPanelSlant(uvs: number[], trim: number) {
  if (!trim) return uvs
  const [left, bottom, , top, right] = uvs
  const crop = (right - left) * trim
  return [left, bottom, left + crop, top, right, top, right - crop, bottom]
}

function slantedPanelSurface(width: number, height: number, s: number, trim = 0) {
  return <UiEntity uiTransform={absolute(0, 0, width, height)}>
    <UiEntity uiTransform={absolute(8 * s - width * 16 / 480, 13 * s - height * 12 / 232,
      width * 512 / 480, height * 256 / 232)}
      uiBackground={{ texture: slantedPanelTexture, textureMode: 'stretch', uvs: trimPanelSlant(slantedPanelShadowUvs, trim) }} />
    <UiEntity uiTransform={absolute(0, 0, width, height)}
      uiBackground={{ texture: slantedPanelTexture, textureMode: 'stretch', uvs: trimPanelSlant(slantedPanelUvs, trim) }} />
  </UiEntity>
}

const menuPanelWidth = 1056
const menuPanelHeight = 544
const menuPanelTrim = 0.085
const panelCloseSize = 65
const panelCloseRed = Color4.fromHexString('#D51919')

function panelCloseButton(game: Encounter, width: number, frameTop: number, s: number, action: () => void, enabled = true) {
  const size = panelCloseSize * s
  return <UiEntity uiTransform={absolute(width - size - 2 * s, frameTop - size / 2, size, size, enabled)}
    {...uiButtonEvents(game, action, enabled)}>
    {shadowedText('X', 0, 0, size, size, 56 * s, enabled ? panelCloseRed : muted)}
  </UiEntity>
}

function slantedPanelRowLeft(width: number, height: number, y: number, rowWidth: number, rowHeight: number) {
  const mid = (y + rowHeight / 2) / height
  const left = width * (1 - mid) * slantedPanelLeftCut
  const right = width * (1 - mid * slantedPanelRightCut)
  return (left + right - rowWidth) / 2
}

const defeatWardenTexture = {
  src: hudImages.bossPortrait, wrapMode: 'clamp', filterMode: 'bi-linear'
} as const
const defeatWardenTint = Color4.create(0.94, 0.88, 0.78, 1)
const slantedButtonPalettes = {
  gold: {
    faceTop: Color4.fromHexString('#D89A31'), faceMiddle: Color4.fromHexString('#A36812'),
    faceBottom: Color4.fromHexString('#70450B'),
    rimLeft: Color4.fromHexString('#EB8D21'), rimRight: Color4.fromHexString('#FFCF4C'),
    glint: Color4.fromHexString('#FFF0B0')
  },
  bronze: {
    faceTop: Color4.fromHexString('#683911'), faceMiddle: Color4.fromHexString('#4D250F'),
    faceBottom: Color4.fromHexString('#31150D'),
    rimLeft: Color4.fromHexString('#A75926'), rimRight: Color4.fromHexString('#E2A54C'),
    glint: Color4.fromHexString('#FFE0A0')
  },
  ice: {
    faceTop: Color4.fromHexString('#0E5460'), faceMiddle: Color4.fromHexString('#0C2C5A'),
    faceBottom: Color4.fromHexString('#0D153E'),
    rimLeft: Color4.fromHexString('#4874FD'), rimRight: Color4.fromHexString('#29DBF8'),
    glint: Color4.fromHexString('#E5FAFF')
  }
}
const slantedButtonShadow = Color4.create(0.045, 0.015, 0.008, 0.56)
const slantedButtonPenumbra = Color4.create(0.045, 0.015, 0.008, 0.16)

type ButtonSlant = { left: number; right: number }
const slantedButtonSlope = { left: 0.52, right: 0.52 }

function slantedButtonBands(width: number, height: number, slant: ButtonSlant, count: number) {
  const bandHeight = height / count
  return Array.from({ length: count }, (_, i) => {
    const t = (i + 0.5) / count
    const left = height * (1 - t) * slant.left
    const right = height * t * slant.right
    const y = i * bandHeight
    return { t, left, y, width: width - left - right, height: Math.min(bandHeight + 0.20, height - y) }
  })
}

function slantedButtonFace(width: number, height: number, slant: ButtonSlant,
  palette: keyof typeof slantedButtonPalettes, time: number | undefined, enabled: boolean) {
  const tones = slantedButtonPalettes[palette]
  // Keep each strip opaque so the overlaps blend cleanly along the rim.
  const shade = (color: Color4) => enabled ? color : Color4.lerp(cardStatFill, color, 0.58)
  const faceTop = shade(tones.faceTop), faceMiddle = shade(tones.faceMiddle), faceBottom = shade(tones.faceBottom)
  const rimLeft = shade(tones.rimLeft), rimRight = shade(tones.rimRight), glint = shade(tones.glint)
  const rim = height * 0.059
  const topLeft = height * slant.left
  const bottomRight = width - height * slant.right
  const topLength = width - topLeft
  const leftLength = height * Math.hypot(1, slant.left)
  const rightLength = height * Math.hypot(1, slant.right)
  const perimeter = topLength + rightLength + bottomRight + leftLength
  const phase = ((time ?? 0) % 2.8) / 2.8

  function rimColor(x: number, along: number) {
    const base = Color4.lerp(rimLeft, rimRight, x / width)
    if (time === undefined) return base
    const offset = Math.abs(along / perimeter - phase)
    const distance = Math.min(offset, 1 - offset)
    const highlight = 0.96 * clamp01(1 - distance / 0.077) ** 2
      + 0.84 * clamp01(1 - (0.5 - distance) / 0.077) ** 2
    return Color4.lerp(base, glint, highlight)
  }

  function horizontalRim(left: number, right: number, y: number, from: number, direction: number) {
    const steps = time === undefined ? 24 : 40
    const stepWidth = (right - left) / steps
    return <UiEntity uiTransform={absolute(left, y, right - left, rim)}>
      {Array.from({ length: steps }, (_, i) => {
        const start = i * stepWidth
        const center = start + stepWidth / 2
        return <UiEntity key={i} uiTransform={absolute(start, 0, Math.min(stepWidth + 0.2, right - left - start), rim)}
          uiBackground={{ color: rimColor(left + center, from + center * direction) }} />
      })}
    </UiEntity>
  }

  // Solid HUD bands form the angled edges. The glints turn each corner by following the perimeter.
  const bands = slantedButtonBands(width, height, slant, time === undefined ? 26 : 36)
  const leftRimWidth = rim * leftLength / height
  const rightRimWidth = rim * rightLength / height
  return <UiEntity uiTransform={absolute(0, 0, width, height)}>
    {bands.map((band, i) => <UiEntity key={i} uiTransform={absolute(band.left, band.y, band.width, band.height)}
      uiBackground={{ color: band.t < 0.5 ? Color4.lerp(faceTop, faceMiddle, band.t * 2) :
        Color4.lerp(faceMiddle, faceBottom, band.t * 2 - 1) }}>
      {rect(0, 0, leftRimWidth, band.height, rimColor(band.left, perimeter - band.t * leftLength))}
      {rect(band.width - rightRimWidth, 0, rightRimWidth, band.height,
        rimColor(band.left + band.width, topLength + band.t * rightLength))}
    </UiEntity>)}
    {horizontalRim(topLeft, width - rim * slant.right, 0, 0, 1)}
    {horizontalRim(rim * slant.left, bottomRight, height - rim,
      perimeter - leftLength - rim * slant.left, -1)}
  </UiEntity>
}

type ButtonHover = { active: boolean; from: number; at: number }

function buttonHoverAmount(hover: ButtonHover, time: number) {
  const t = clamp01((time - hover.at) / (hover.active ? 0.13 : 0.085))
  return hover.from + (Number(hover.active) - hover.from) * (1 - (1 - t) ** 2)
}

type SlantedButtonProps = {
  key?: string
  game: Encounter; label: string; x: number; y: number; width: number; height: number
  palette: keyof typeof slantedButtonPalettes; action: () => void; enabled: boolean; coinCost?: number
  staticRim?: boolean; slant?: ButtonSlant
}

function SlantedButton({ game, label, x, y, width, height, palette, action, enabled, coinCost,
  staticRim = false, slant = slantedButtonSlope }: SlantedButtonProps) {
  const [hover, setHover] = ReactEcs.useState<ButtonHover>({ active: false, from: 0, at: game.uiTime })
  function changeHover(active: boolean) {
    const at = game.uiTime
    setHover(previous => previous.active === active ? previous : { active, from: buttonHoverAmount(previous, at), at })
  }
  const amount = enabled ? buttonHoverAmount(hover, game.uiTime) : 0
  const scale = 1 + 0.08 * amount
  const scaledWidth = width * scale, scaledHeight = height * scale
  const shadowBands = slantedButtonBands(scaledWidth, scaledHeight, slant, staticRim ? 16 : 22)
  const price = coinCost === undefined ? undefined : String(coinCost)
  const priceWidth = price ? Math.max(price.length, 2) * height * 0.30 : 0
  const coinSize = height * 0.53
  const priceGap = height * 0.12
  const priceFootprint = price ? priceWidth + coinSize + height * 0.30 + priceGap : 0
  const availableLabelWidth = width - height * (Math.max(slant.left, slant.right) + 0.18) - priceFootprint
  const labelSize = Math.min(height * 0.46, availableLabelWidth / (0.72 * label.length))
  const labelWidth = price ? Math.min(availableLabelWidth, label.length * labelSize * 0.76) : width
  const labelLeft = (width - labelWidth - priceFootprint) / 2
  const priceLeft = labelLeft + labelWidth + height * 0.30
  const rimTime = enabled || price !== undefined ? game.uiTime + (palette === 'ice' ? 0.4 : 0) : 0
  const labelColor = enabled ? white : muted
  const priceColor = enabled ? roundTitleColor : Color4.lerp(cardStatFill, roundTitleColor, 0.72)

  return <UiEntity uiTransform={absolute(x, y, width, height, enabled)}
    {...uiButtonEvents(game, action, enabled, () => changeHover(true))}
    onMouseLeave={enabled ? () => changeHover(false) : undefined}>
    <UiEntity uiTransform={absolute((width - scaledWidth) / 2, (height - scaledHeight) / 2, scaledWidth, scaledHeight)}>
      {shadowBands.map((band, i) => <UiEntity key={'penumbra-' + i}
        uiTransform={absolute(band.left - scaledHeight * 0.014, band.y + scaledHeight * 0.13,
          band.width + scaledHeight * 0.059, band.height)} uiBackground={{ color: slantedButtonPenumbra }} />)}
      {shadowBands.map((band, i) => <UiEntity key={'shadow-' + i}
        uiTransform={absolute(band.left + scaledHeight * 0.024, band.y + scaledHeight * 0.09, band.width, band.height)}
        uiBackground={{ color: slantedButtonShadow }} />)}
      {slantedButtonFace(scaledWidth, scaledHeight, slant, palette,
        staticRim ? undefined : rimTime, enabled)}
      {scaledText(label, labelLeft * scale, 0, labelWidth * scale, scaledHeight, labelSize, scale, labelColor, center)}
      {price ? <UiEntity uiTransform={absolute(priceLeft * scale, 0, (priceWidth + priceGap + coinSize) * scale, scaledHeight)}>
        {scaledText(price, 0, 0, priceWidth * scale, scaledHeight, height * 0.43, scale, priceColor, 'middle-right')}
        {icon('coin', (priceWidth + priceGap) * scale, (scaledHeight - coinSize * scale) / 2, coinSize * scale, undefined, enabled ? 1 : 0.72)}
      </UiEntity> : null}
    </UiEntity>
  </UiEntity>
}

const resultPanelWidth = 724
const resultPanelScale = 1.22
const resultPanelRightMargin = 54
const resultPanelRevealSeconds = 0.55
const panelBackdropFadeSeconds = 1.8
const welcomeBackdropOpacity = 0.62
const victoryStarTexture = { ...progressionTexture, src: victoryStarTexturePath }
const victoryStarFrames = Array.from({ length: 32 }, (_, frame) =>
  atlas((frame % 8) * 128, Math.floor(frame / 8) * 128, 128, 128, 1024, 512))
const victoryStarFramesPerSecond = 24

function welcomePanel(game: Encounter, w: number, h: number, s: number) {
  const width = resultPanelWidth * s, height = 256 * s
  const logoWidth = 506 * s, logoHeight = logoWidth / 4, logoY = 18 * s
  const buttonWidth = 288 * s, buttonHeight = 64.8 * s, buttonGap = 6 * s, buttonY = 164 * s
  const logoX = slantedPanelRowLeft(width, height, logoY, logoWidth, logoHeight)
  const playX = slantedPanelRowLeft(width, height, buttonY, 2 * buttonWidth + buttonGap, buttonHeight)
  const ready = !game.progress.buying
  const left = isMobile() ? (w - width) / 2 : w - width - resultPanelRightMargin * s
  return <UiEntity uiTransform={absolute(left, (h - height) / 2, width, height)}>
    {slantedPanelSurface(width, height, s)}
    <UiEntity uiTransform={absolute(logoX, logoY, logoWidth, logoHeight)}
      uiBackground={{ texture: { src: hudImages.logo }, textureMode: 'stretch' }} />
    <SlantedButton game={game} label="PLAY" x={playX} y={buttonY} width={buttonWidth} height={buttonHeight}
      palette="gold" action={() => game.playFromWelcome()} enabled={ready} />
    <SlantedButton game={game} label="UPGRADE" x={playX + buttonWidth + buttonGap} y={buttonY}
      width={buttonWidth} height={buttonHeight} palette="ice" action={() => game.progress.openUpgrades()} enabled={ready} />
  </UiEntity>
}

function result(game: Encounter, w: number, h: number, s: number, pixelScale: number) {
  const { won, cause, rewards } = game.result!
  const mobile = isMobile()
  const mobileDefeat = mobile && !won
  const showCause = !won && cause !== 'Out of hearts'
  const age = game.resultAge
  const rewardReadyAt = Math.max(rewardRevealSeconds, resultStarImpactAt(rewards.stars - 1) + resultStarSettleSeconds)
  const showButtons = won ? age >= rewardReadyAt : game.resultRevealProgress === undefined
  const remaining = 1 - clamp01(age / resultPanelRevealSeconds)
  const buttonTop = won ? 310 : showCause ? 202 : 164
  const width = resultPanelWidth * s, height = (buttonTop + 92) * s
  const snap = (value: number) => Math.round(value * pixelScale) / pixelScale
  const buttonWidth = snap(288 * s), buttonHeight = snap(64.8 * s)
  const buttonGap = snap(6 * s)
  const rightAligned = !mobile || (mobileDefeat && w > h)
  const left = rightAligned ? w - width - resultPanelRightMargin * s : (w - width) / 2
  const panelX = snap(left + 64 * s * remaining ** 3)
  const panelY = snap(mobileDefeat && w <= h ? h - height - h * 0.06 : (h - height) / 2)
  const titleY = 14 * s, titleWidth = width - 110 * s, titleHeight = 146 * s
  const causeY = 163 * s, causeWidth = width - 112 * s, causeHeight = 33 * s
  const starsY = 221 * s, starSpacing = 110 * s
  const rewardY = 272 * s, rewardHeight = 28 * s, rewardWidth = width - 112 * s
  const totalStars = awardedStars(rewards)
  const totalLabel = totalStars === 1 ? '1 STAR' : totalStars + ' STARS'
  const rewardLabel = rewards.starMultiplier && rewards.starMultiplier > 1 ?
    `${rewards.stars} × ${rewards.starMultiplier} = ${totalLabel}` : totalLabel
  const buttonY = snap(panelY + buttonTop * s) - panelY

  const rowLeft = (y: number, rowWidth: number, rowHeight: number) => slantedPanelRowLeft(width, height, y, rowWidth, rowHeight)
  const buttonRowWidth = 2 * buttonWidth + buttonGap
  const retryX = snap(panelX + rowLeft(buttonY, buttonRowWidth, buttonHeight)) - panelX
  const upgradeX = retryX + buttonWidth + buttonGap

  const upgradeReady = showButtons && !game.progress.waitingForReward
  return <UiEntity uiTransform={{ ...absolute(panelX, panelY, width, height), opacity: 1 - remaining ** 2 }}>
    {slantedPanelSurface(width, height, s)}
    {won ? [0, 1, 2].map(i => revealStar(i, rowLeft(starsY, 0, 0) + (i - 1) * starSpacing, starsY,
      s, i < rewards.stars, age)) : null}
    {won && showButtons ? shadowedText(rewardLabel, rowLeft(rewardY, rewardWidth, rewardHeight), rewardY,
      rewardWidth, rewardHeight, 20 * s, gold) : null}
    {mobile && game.startupImageReady(mobileTitleTexture)
      ? mobileTitle(won ? 'YOU WIN' : 'DEFEAT', rowLeft(titleY, titleWidth, titleHeight), titleY, titleWidth, titleHeight, 91 * s)
      : shadowedText(won ? 'YOU WIN' : 'DEFEAT', rowLeft(titleY, titleWidth, titleHeight), titleY, titleWidth,
        titleHeight, 114 * s, roundTitleColor)}
    {showCause ? shadowedText(cause, rowLeft(causeY, causeWidth, causeHeight), causeY, causeWidth, causeHeight, 20 * s) : null}
    {showButtons ? <SlantedButton game={game} label="TRY AGAIN"
      x={retryX} y={buttonY} width={buttonWidth} height={buttonHeight}
      palette="gold" action={() => game.rematch()} enabled={true} /> : null}
    {showButtons ? <SlantedButton key={upgradeReady ? 'upgrade' : 'upgrade-disabled'} game={game} label="UPGRADE"
      x={upgradeX} y={buttonY} width={buttonWidth} height={buttonHeight}
      palette="ice" action={() => game.progress.openUpgrades()} enabled={upgradeReady} /> : null}
  </UiEntity>
}

function revealStar(slot: number, x: number, y: number, s: number, earned: boolean, age: number) {
  const stampAge = earned ? age - resultStarImpactAt(slot) : -Infinity
  const landed = stampAge >= 0
  const approach = clamp01(1 + stampAge / resultStarDropSeconds)
  const settle = clamp01(stampAge / resultStarSettleSeconds)
  const drop = approach ** 2.4
  const size = 112 * s, anchor = size * 1.65
  const squash = 0.22 * (1 - settle) ** 2 * Math.cos(settle * Math.PI * 3)
  const starSize = size * (landed ? 1 - squash : 1.30 - 0.52 * drop)
  const lift = landed ? 0 : size * 0.15 * (1 - drop)
  const opacity = landed ? 1 : smoothstep(clamp01(approach / 0.22))
  const ringSize = size * (0.80 + 0.91 * settle)
  const frame = Math.floor(Math.max(0, stampAge) * victoryStarFramesPerSecond) % victoryStarFrames.length
  const outlineAt = anchor - size / 2
  const starX = anchor - starSize / 2, starY = starX - lift
  const shadowX = size * 0.045, shadowY = size * 0.065
  const starBackground = { texture: victoryStarTexture, textureMode: 'stretch', uvs: victoryStarFrames[frame] } as const

  return <UiEntity key={slot} uiTransform={absolute(x - anchor, y - anchor, 2 * anchor, 2 * anchor)}>
    {!landed ? icon('outline', outlineAt + shadowX, outlineAt + shadowY, size, undefined, 0.64, hudTextShadow) : null}
    {!landed ? icon('outline', outlineAt, outlineAt, size, undefined, 0.64) : null}
    {landed && settle < 1 ? <UiEntity uiTransform={absolute(anchor - ringSize / 2, anchor - ringSize / 2, ringSize, ringSize)}
      uiBackground={{ texture: learnRingTexture, textureMode: 'stretch', color: { ...gold, a: 0.9 * (1 - settle) ** 2 } }} /> : null}
    {opacity > 0 ? <UiEntity uiTransform={{
      ...absolute(starX + shadowX, starY + shadowY, starSize, starSize), opacity
    }} uiBackground={{ ...starBackground, color: hudTextShadow }} /> : null}
    {opacity > 0 ? <UiEntity uiTransform={{
      ...absolute(starX, starY, starSize, starSize), opacity
    }} uiBackground={starBackground} /> : null}
  </UiEntity>
}

function leaderboard(game: Encounter, w: number, h: number, s: number) {
  const progress = game.progress
  const playerStars = progress.profile.stars
  const own = progress.ranked ? progress.board?.own
    : playerStars > 0 ? { rank: 1, name: progress.playerName ?? 'You', stars: playerStars } : undefined
  const rows = progress.ranked ? progress.board?.top ?? [] : own ? [own] : []
  const ownOutside = own && !rows.some(row => row.rank === own.rank) ? own : undefined
  const pageSize = 10
  const pageCount = Math.ceil(rows.length / pageSize)
  const page = Math.min(progress.boardPage, Math.max(0, pageCount - 1))
  const start = page * pageSize
  const visibleRows = rows.slice(start, start + pageSize)
  const width = 920 * s, frameTop = panelCloseSize * s / 2
  const tableX = 104 * s, tableY = 128 * s, tableWidth = 736 * s
  const subtitleY = 88 * s, subtitleHeight = 28 * s
  const badgeWidth = 228 * s, badgeHeight = 37 * s
  const badgeX = tableX + tableWidth - badgeWidth
  const badgeY = subtitleY + (subtitleHeight - badgeHeight) / 2
  const titleWidth = badgeX - tableX - 20 * s
  const starTotal = String(playerStars)
  const totalWidth = 74 * s
  const totalSize = Math.min(23 * s, totalWidth / (0.78 * starTotal.length))
  const rowHeight = 42 * s, columnsHeight = 42 * s, rowInset = 12 * s
  const rowWidth = tableWidth - 2 * rowInset
  const tableHeight = columnsHeight + pageSize * rowHeight + 8 * s
  const tableBottom = tableY + tableHeight
  const pagerY = tableBottom + 12 * s, pagerHeight = 38 * s, pagerWidth = 120 * s
  const tableCenter = tableX + tableWidth / 2
  const refreshWidth = 136 * s
  const ownY = progress.ranked || pageCount > 1 ? pagerY + pagerHeight + 12 * s : pagerY
  const statusY = ownOutside ? ownY + rowHeight + 20 * s : ownY
  const showStatus = rows.length > 0 && progress.boardNotice
  const height = statusY + (showStatus ? 43 : 21) * s
  const emptyY = (tableHeight - 111 * s) / 2
  const starSize = 21 * s, rankX = 15 * s, nameX = 123 * s, starX = rowWidth - 37 * s
  const starsRight = starX - 9 * s, starsWidth = 148 * s, starsX = starsRight - starsWidth
  const nameWidth = starsX - nameX - 20 * s
  const ownFill = Color4.create(0.29, 0.14, 0.04, 1)
  const status = progress.boardNotice || (progress.boardRefreshing ? 'Loading standings…' :
    progress.ranked ? 'No ranked wins yet' : 'No session stars yet')

  const row = ({ rank, name, stars }: Standing, y: number, isYou: boolean) => {
    const label = isYou && name === unnamedPlayer ? progress.playerName ?? name : name
    return <UiEntity key={rank} uiTransform={{
      ...absolute(rowInset, y, rowWidth, rowHeight), borderRadius: 6 * s
    }} uiBackground={isYou ? { color: ownFill } : undefined}>
      {shadowedText('#' + rank, rankX, 0, nameX - rankX - 10 * s, rowHeight, 19 * s, gold, 'middle-left')}
      {shadowedText(label, nameX, 0, nameWidth, rowHeight,
        Math.min(20 * s, nameWidth / (0.78 * Math.max(1, label.length))), white, 'middle-left')}
      {shadowedText(String(stars), starsX, 0, starsWidth, rowHeight, 20 * s, gold, 'middle-right')}
      {icon('star', starX, (rowHeight - starSize) / 2, starSize)}
      {isYou ? null : rect(rankX, rowHeight - s, rowWidth - 2 * rankX, s, cardRule)}
    </UiEntity>
  }

  const surface = <UiEntity uiTransform={absolute(0, frameTop, width, height)}>
    {slantedPanelSurface(width, height, s, menuPanelTrim)}
  </UiEntity>
  return panel(w, h, width, height + frameTop, <UiEntity uiTransform={absolute(0, 0, width, height + frameTop)}>
    <UiEntity uiTransform={absolute(0, frameTop, width, height)}>
      {shadowedText('LEADERBOARD', tableX, 19 * s, titleWidth, 69 * s, 57 * s, gold, 'middle-left')}
      {shadowedText(progress.ranked ? 'GLOBAL TOP ' + leaderboardLimit : 'SESSION',
        tableX, subtitleY, titleWidth, subtitleHeight, 22 * s, gold, 'middle-left')}
      {inset(badgeX, badgeY, badgeWidth, badgeHeight, s,
        shadowedText('YOUR STARS', 13 * s, 0, 100 * s, badgeHeight, 15 * s, cardStatLabel, 'middle-left'),
        shadowedText(starTotal, 112 * s, 0, totalWidth, badgeHeight, totalSize, gold, 'middle-right'),
        icon('star', 195 * s, (badgeHeight - starSize) / 2, starSize))}
      {rows.length ? inset(tableX, tableY, tableWidth, tableHeight, s,
        shadowedText('RANK', rowInset + rankX, 0, 95 * s, columnsHeight, 15 * s, cardStatLabel, 'middle-left'),
        shadowedText('PLAYER', rowInset + nameX, 0, nameWidth, columnsHeight, 15 * s, cardStatLabel, 'middle-left'),
        shadowedText('TOTAL STARS', rowInset + starsX, 0, starsWidth + starSize + 9 * s, columnsHeight, 15 * s, cardStatLabel, 'middle-right'),
        rect(rowInset + rankX, columnsHeight - s, rowWidth - 2 * rankX, s, cardRule),
        ...visibleRows.map((item, i) => row(item, columnsHeight + i * rowHeight, own?.rank === item.rank))) :
        inset(tableX, tableY, tableWidth, tableHeight, s,
          cornerIcon('trophy', (tableWidth - 64 * s) / 2, emptyY, 64 * s),
          shadowedText(status, 0, emptyY + 74 * s, tableWidth, 37 * s, 21 * s, cardStatLabel))}
      {pageCount > 1 ? <UiEntity uiTransform={absolute(tableCenter - 220 * s, pagerY, 440 * s, pagerHeight)}>
        <SlantedButton game={game} label="PREV" x={0} y={0}
          width={pagerWidth} height={pagerHeight} palette="gold" staticRim enabled={page > 0}
          action={() => { progress.boardPage = page - 1 }} />
        {shadowedText(`${start + 1}–${start + visibleRows.length} / ${rows.length}`,
          pagerWidth, 0, 200 * s, pagerHeight, 17 * s, gold)}
        <SlantedButton game={game} label="NEXT" x={pagerWidth + 200 * s} y={0}
          width={pagerWidth} height={pagerHeight} palette="gold" staticRim enabled={page + 1 < pageCount}
          action={() => { progress.boardPage = page + 1 }} />
      </UiEntity> : null}
      {progress.ranked ? <SlantedButton game={game} label={progress.boardRefreshing ? 'REFRESHING' : 'REFRESH'}
        x={tableX + tableWidth - refreshWidth} y={pagerY} width={refreshWidth} height={pagerHeight}
        palette="gold" enabled={!progress.boardRefreshing} action={() => progress.refreshBoard()} /> : null}
      {ownOutside ? inset(tableX, ownY, tableWidth, rowHeight + 12 * s, s,
        row(ownOutside, 6 * s, true)) : null}
      {showStatus ? shadowedText(progress.boardNotice, tableX, statusY, tableWidth, 24 * s, 15 * s, white) : null}
    </UiEntity>
    {panelCloseButton(game, width, frameTop, s, () => progress.closeBoard())}
  </UiEntity>, surface)
}

type UpgradeLayout = {
  x: number; y: number; artWidth: number; detailX: number; detailWidth: number; height: number; scale: number
}

function upgradeCardRays(width: number, height: number, centerY: number, s: number, tint: Color4, opacity: number) {
  const rim = 4 * s
  return <UiEntity uiTransform={{
    ...absolute(rim, rim, width - 2 * rim, height - 2 * rim), borderRadius: 11 * s, overflow: 'hidden'
  }}>
    <UiEntity uiTransform={{ ...absolute(-rim, centerY - width / 2 - rim, width, width), opacity }}
      uiBackground={{ texture: cardEffects, textureMode: 'stretch', uvs: cardRayUvs, color: tint }} />
  </UiEntity>
}

function upgradeWeapons(game: Encounter, layout: UpgradeLayout) {
  const { x, y, artWidth, detailX, detailWidth, height, scale: s } = layout
  const p = game.progress
  const weapon = p.selected, level = p.profile.levels[weapon], cost = upgradeCosts[level]
  const current = game.stats(weapon), next = playerStats(weapon, Math.min(5, level + 1))
  const canBuy = cost !== undefined && p.profile.coins >= cost && !p.buying && !p.waitingForReward
  const normalStats = statValues(current), nextStats = statValues(next)
  const tween = clamp01((game.uiTime - p.upgradeAt) / 0.38)
  const before = p.upgradedWeapon === weapon && tween < 1 ? playerStats(weapon, level - 1).bars : current.bars
  const accent = cardTint(weapon)
  const choices = ['flame', 'ice', 'tesla', 'rocket'] as const
  const thumbGap = 12 * s, thumbHeight = 56 * s, thumbWidth = (artWidth - 3 * thumbGap) / 4
  const cardTop = thumbHeight + 12 * s, cardHeight = height - cardTop
  const gunWidth = 360 * s
  const detailPadding = 18 * s, detailInnerWidth = detailWidth - 2 * detailPadding

  return <UiEntity uiTransform={absolute(x, y, detailX + detailWidth, height)}>
    {choices.map((id, i) => {
      const selected = id === weapon
      const thumbGunWidth = 80 * s, thumbGunHeight = thumbGunWidth / gunRenderAspect
      return <UiEntity key={id} uiTransform={absolute(i * (thumbWidth + thumbGap), 0, thumbWidth, thumbHeight, !p.buying)}
        {...uiButtonEvents(game, () => { p.selected = id; p.notice = '' }, !p.buying)}>
        {weaponFrame(id, thumbWidth, thumbHeight, s * 0.54, selected ? 5 : 2, 0)}
        <UiEntity uiTransform={absolute((thumbWidth - thumbGunWidth) / 2, (thumbHeight - thumbGunHeight) / 2, thumbGunWidth, thumbGunHeight)}
          uiBackground={{ texture: cardTexture(id), textureMode: 'stretch' }} />
      </UiEntity>
    })}
    <UiEntity uiTransform={absolute(0, cardTop, artWidth, cardHeight)}>
      {weaponFrame(weapon, artWidth, cardHeight, s, 4, game.uiTime)}
      {upgradeCardRays(artWidth, cardHeight, 186 * s, s, accent, 0.49)}
      {shadowedText(weapons[weapon].title.toUpperCase(), 23 * s, 15 * s, artWidth - 46 * s, 46 * s, 29 * s, white, 'middle-left')}
      {rect(23 * s, 65 * s, artWidth - 46 * s, s, cardRule)}
      {rect(23 * s, 64 * s, 72 * s, 3 * s, accent)}
      <UiEntity uiTransform={absolute((artWidth - gunWidth) / 2, 66 * s, gunWidth, gunWidth / gunRenderAspect)}
        uiBackground={{ texture: cardTexture(weapon), textureMode: 'stretch' }} />
      {inset(18 * s, cardHeight - 48 * s, artWidth - 36 * s, 34 * s, s,
        shadowedText('LEVEL ' + level + ' / 5', 0, 0, artWidth - 36 * s, 34 * s, 20 * s, white))}
    </UiEntity>
    <UiEntity uiTransform={{ ...absolute(detailX, 0, detailWidth, height), borderRadius: 12 * s }}
      uiBackground={{ color: cardStatFill }}>
      {shadowedText(weapons[weapon].title.toUpperCase(), detailPadding, 13 * s, detailInnerWidth, 39 * s, 23 * s, white, 'middle-left')}
      {rect(detailPadding, 57 * s, detailInnerWidth, s, cardRule)}
      {rect(detailPadding, 56 * s, 56 * s, 3 * s, accent)}
      {weaponStatLabels.map((label, i) => {
        const amount = before[i] + (current.bars[i] - before[i]) * (1 - (1 - tween) ** 3)
        const values = normalStats[i] === nextStats[i] ? normalStats[i] : normalStats[i] + ' → ' + nextStats[i]
        return <UiEntity key={label} uiTransform={absolute(detailPadding, (71 + i * 63) * s, detailInnerWidth, 60 * s)}>
          {shadowedText(label, 0, 0, 122 * s, 27 * s, 15 * s, cardStatLabel, 'middle-left')}
          {shadowedText(values, 124 * s, 0, detailInnerWidth - 124 * s, 27 * s, 16 * s, white, 'middle-right')}
          {rail(0, 33 * s, detailInnerWidth, 13 * s, amount, accent)}
          {rect(0, 56 * s, detailInnerWidth, s, cardRule)}
        </UiEntity>
      })}
      {p.notice ? shadowedText(p.notice, detailPadding, 286 * s, detailInnerWidth, 28 * s, 14 * s, white, 'middle-left') : null}
      <SlantedButton key={canBuy ? 'buy' : 'buy-disabled'} game={game}
        label={level === 5 ? 'MAXED' : p.buying ? 'UPGRADING…' : 'UPGRADE'} x={detailPadding} y={height - 80 * s}
        width={detailInnerWidth} height={54 * s} palette="gold" coinCost={cost}
        action={() => p.buy(weapon, game.uiTime)} enabled={canBuy} />
    </UiEntity>
  </UiEntity>
}

function upgradeBoss(game: Encounter, layout: UpgradeLayout) {
  const { x, y, artWidth, detailX, detailWidth, height, scale: s } = layout
  const portraitHeight = 352 * s, portraitWidth = portraitHeight * 864 / 720
  const buttonHeight = 61 * s, buttonGap = 34 * s
  const stackHeight = bossModes.length * buttonHeight + (bossModes.length - 1) * buttonGap
  const stackTop = (height - stackHeight - 70 * s) / 2
  return <UiEntity uiTransform={absolute(x, y, detailX + detailWidth, height)}>
    <UiEntity uiTransform={absolute(0, 0, artWidth, height)}>
      {weaponFrame('rocket', artWidth, height, s, 4, game.uiTime)}
      {upgradeCardRays(artWidth, height, height / 2, s, gold, 0.44)}
      <UiEntity uiTransform={absolute((artWidth - portraitWidth) / 2, (height - portraitHeight) / 2, portraitWidth, portraitHeight)}
        uiBackground={{ texture: defeatWardenTexture, textureMode: 'stretch', color: defeatWardenTint }} />
    </UiEntity>
    <UiEntity uiTransform={absolute(detailX, 0, detailWidth, height)}>
      {bossModes.map((mode, i) => {
        const selected = game.progress.bossMode === mode
        const multiplier = bossStarMultipliers[mode]
        const buttonY = stackTop + i * (buttonHeight + buttonGap)
        return <UiEntity key={mode} uiTransform={absolute(0, buttonY, detailWidth, buttonHeight + 26 * s)}>
          <SlantedButton game={game} label={mode.toUpperCase() + ' MODE'} x={0} y={0} width={detailWidth} height={buttonHeight}
            palette={selected ? 'gold' : 'bronze'} staticRim action={() => { game.progress.bossMode = mode }} enabled />
          {shadowedText(`x${multiplier} ${multiplier === 1 ? 'STAR' : 'STARS'}`, 0, buttonHeight + 8 * s, detailWidth, 18 * s, 16 * s,
            selected ? gold : white)}
        </UiEntity>
      })}
      {shadowedText('Applies to the next fight.', 0, height - 66 * s, detailWidth, 31 * s, 15 * s, white)}
    </UiEntity>
  </UiEntity>
}

function UpgradePanel({ game, w, h, s }: { game: Encounter; w: number; h: number; s: number }) {
  const p = game.progress
  const tab = p.upgradeTab
  const width = menuPanelWidth * s, height = menuPanelHeight * s, trim = menuPanelTrim
  const tabWidth = 228 * s, tabHeight = 49 * s, tabGap = 4 * s, tabLift = 8 * s
  const tabRow = tabHeight + tabLift
  const headerY = 24 * s, headerHeight = 53 * s
  const bodyY = 96 * s, bodyHeight = 408 * s
  const artWidth = 456 * s, detailX = artWidth + 24 * s, detailWidth = 322 * s
  const contentWidth = detailX + detailWidth
  const leftCut = (slantedPanelLeftCut - trim) / (1 - trim)
  const rightCut = (slantedPanelRightCut - trim) / (1 - trim)
  const tabSlant = { left: width * leftCut / height, right: width * rightCut / height }
  const tabX = width * leftCut + tabLift * tabSlant.left
  const leftEdge = width * (1 - headerY / height) * leftCut
  const rightEdge = width * (1 - (bodyY + bodyHeight) / height * rightCut)
  const contentX = (leftEdge + rightEdge - contentWidth) / 2
  const layout = { x: contentX, y: bodyY, artWidth, detailX, detailWidth, height: bodyHeight, scale: s }
  const surface = <UiEntity uiTransform={absolute(0, tabRow, width, height)}>{slantedPanelSurface(width, height, s, trim)}</UiEntity>

  return panel(w, h, width, height + tabRow, <UiEntity uiTransform={absolute(0, 0, width, height + tabRow)}>
    <SlantedButton game={game} label="WEAPONS" x={tabX} y={0} width={tabWidth} height={tabHeight} slant={tabSlant}
      palette={tab === 'weapons' ? 'gold' : 'bronze'} staticRim action={() => { p.upgradeTab = 'weapons' }} enabled={!p.buying} />
    <SlantedButton game={game} label="BOSS" x={tabX + tabWidth + tabGap} y={0} width={tabWidth} height={tabHeight} slant={tabSlant}
      palette={tab === 'boss' ? 'gold' : 'bronze'} staticRim action={() => { p.upgradeTab = 'boss' }} enabled={!p.buying} />
    <UiEntity uiTransform={absolute(0, tabRow, width, height)}>
      {shadowedText(tab === 'weapons' ? 'UPGRADE WEAPONS' : 'BOSS DIFFICULTY', contentX, headerY,
        contentWidth, headerHeight, 39 * s, gold, 'middle-left')}
      {tab === 'weapons' ? upgradeWeapons(game, layout) : upgradeBoss(game, layout)}
    </UiEntity>
    {panelCloseButton(game, width, tabRow, s, () => { p.menu = undefined }, !p.buying)}
  </UiEntity>, surface)
}

const weaponBadgeSize = 106
const weaponBadgeBottomInset = 50

const weaponBadgeTile: Record<Weapon, number> = { flame: 60, ice: 61, rocket: 62, tesla: 63 }
const weaponBadgeTexture = { src: hudImages.weaponBadge, wrapMode: 'clamp', filterMode: 'bi-linear' } as const
const ultimateBadgeTexture = { ...weaponBadgeTexture, src: hudImages.ultimateBadge }
const readyBadgeColor = Color4.create(1, 1, 1, 1)
const rechargingBadgeColor = Color4.create(0.50, 0.50, 0.50, 1)
const weaponBadgeUvs = Array.from({ length: 64 }, (_, tile) => {
  const inset = 0.5 / 1024
  const left = tile % 8 / 8 + inset
  const right = left + 1 / 8 - 2 * inset
  const top = 1 - Math.floor(tile / 8) / 8 - inset
  const bottom = top - 1 / 8 + 2 * inset
  return [left, bottom, left, top, right, top, right, bottom]
})

function rotatedTextureUvs(angle: number, u: number, v: number, halfWidth: number, halfHeight: number) {
  const c = Math.cos(angle), s = Math.sin(angle)
  return [
    u + (s - c) * halfWidth, v + (-s - c) * halfHeight,
    u + (-c - s) * halfWidth, v + (c - s) * halfHeight,
    u + (c - s) * halfWidth, v + (s + c) * halfHeight,
    u + (c + s) * halfWidth, v + (s - c) * halfHeight
  ]
}

// Rotate the gradient texture inside the square badge while the weapon glyph stays fixed.
const ultimateBadgeSteps = 48
const ultimateBadgeUvs = Array.from({ length: ultimateBadgeSteps }, (_, step) =>
  rotatedTextureUvs(step * 2 * Math.PI / ultimateBadgeSteps, 0.5, 0.5, 0.5, 0.5))

const vialTexture = { ...weaponBadgeTexture, src: hudImages.vial }
const vialUvs: Record<Weapon, number[]> = {
  flame: atlas(0, 0, 128, 128),
  ice: atlas(128, 0, 128, 128),
  rocket: atlas(0, 128, 128, 128),
  tesla: atlas(128, 128, 128, 128)
}

function pickupAnimation(flight: PickupFlight | undefined, time: number, w: number, h: number, s: number,
  endX: number, endY: number, size: number) {
  if (!flight) return { pulse: 1 }
  const age = time - flight.when
  if (age >= pickupFlightSeconds + pickupPulseSeconds) return { pulse: 1 }
  if (age >= pickupFlightSeconds) {
    return { pulse: 1 + 0.24 * Math.sin(Math.PI * (age - pickupFlightSeconds) / pickupPulseSeconds) }
  }
  const t = clamp01(age / pickupFlightSeconds)
  const glide = t * t * (3 - 2 * t)
  const startX = flight.x * w, startY = flight.y * h
  const spriteSize = size + 14 * s * (1 - glide)
  const lift = Math.min(76 * s, Math.hypot(endX - startX, endY - startY) * 0.18)
  const x = startX + (endX - startX) * glide
  const y = startY + (endY - startY) * glide - lift * Math.sin(t * Math.PI)
  return { pulse: 1, sprite: { left: x - spriteSize / 2, top: y - spriteSize / 2, size: spriteSize } }
}

function weaponBadge(game: Encounter, weapon: Weapon, w: number, h: number, s: number) {
  const { fireCooldown: remaining, cooldown, ultimateReady, uiTime: time } = game
  const { tint } = weapons[weapon]
  const progress = 1 - clamp01(remaining / Math.max(0.01, cooldown))
  const tile = Math.floor(progress * 59)
  const ready = remaining <= 0
  const status = !ready ? 'COOLDOWN' : ultimateReady ? 'ULT READY' : 'READY'
  const gradientFrame = ultimateReady ? Math.floor(time * 30) % ultimateBadgeSteps : 0
  const size = weaponBadgeSize * s
  const x = w / 2
  const y = h - size / 2 - weaponBadgeBottomInset * s
  const flight = game.vialFlight?.weapon === weapon ? game.vialFlight : undefined
  const { pulse, sprite } = pickupAnimation(flight, time, w, h, s, x, y, 54 * s)
  const badgeSize = size * pulse
  const frame = absolute(x - badgeSize / 2, y - badgeSize / 2, badgeSize, badgeSize)
  const ringTint = Color4.create(0.32 + tint[0] * 0.68, 0.32 + tint[1] * 0.68, 0.32 + tint[2] * 0.68, 1)
  return (
    <UiEntity uiTransform={absolute(0, 0, w, h)}>
      <UiEntity uiTransform={frame}
        uiBackground={{
          texture: weaponBadgeTexture,
          textureMode: 'stretch',
          uvs: weaponBadgeUvs[weaponBadgeTile[weapon]],
          color: ready ? readyBadgeColor : rechargingBadgeColor
        }} />
      {tile > 0 || ultimateReady ? <UiEntity uiTransform={frame}
        uiBackground={{
          texture: ultimateReady ? ultimateBadgeTexture : weaponBadgeTexture,
          textureMode: 'stretch',
          uvs: ultimateReady ? ultimateBadgeUvs[gradientFrame] : weaponBadgeUvs[tile],
          color: ultimateReady ? readyBadgeColor : ringTint
        }} /> : null}
      {shadowedText(status, x - 90 * s, y + badgeSize / 2 + 5 * s, 180 * s, 26 * s, 17 * s,
        ready && ultimateReady ? ringTint : white)}
      {sprite && flight ? <UiEntity uiTransform={absolute(sprite.left, sprite.top, sprite.size, sprite.size)}
        uiBackground={{ texture: vialTexture, textureMode: 'stretch', uvs: vialUvs[flight.weapon] }} /> : null}
    </UiEntity>
  )
}

function currencyHud(game: Encounter, w: number, h: number, s: number) {
  const { x: iconCenterX, y: iconCenterY } = cornerHud(w, h, s)
  const iconSize = cornerIconDiameter * s
  const numberHeight = 68 * s
  const flight = game.coinFlight
  const { pulse, sprite } = pickupAnimation(flight, game.uiTime, w, h, s, iconCenterX, iconCenterY, iconSize)
  const badgeSize = iconSize * pulse
  const count = String(game.progress.visibleCoins + (game.phase === 'RESULT' ? 0 : game.collectedCoins))
  const numberWidth = Math.max(112, 24 * count.length) * s
  const numberLeft = iconCenterX - badgeSize / 2 - 10 * s - numberWidth
  return <UiEntity uiTransform={absolute(0, 0, w, h)}>
    {shadowedText(count, numberLeft, iconCenterY - numberHeight / 2,
      numberWidth, numberHeight, 38 * s * pulse, gold, 'middle-right')}
    {cornerIcon('coin', iconCenterX - badgeSize / 2, iconCenterY - badgeSize / 2, badgeSize)}
    {game.progress.saveNotice ? shadowedText(game.progress.saveNotice, w - 660 * s, 24 * s,
      462 * s, 32 * s, 15 * s, white, 'middle-right') : null}
    {sprite ? icon('coin', sprite.left, sprite.top, sprite.size) : null}
  </UiEntity>
}

const dustLayers = [
  { src: hudImages.dustFine, tileWidth: 1024, tileHeight: 512, right: 158, down: 32, parallax: 16 },
  { src: hudImages.dustWind, tileWidth: 1024, tileHeight: 512, right: 264, down: 57, parallax: 30, glints: true },
  { src: hudImages.dustNear, tileWidth: 1024, tileHeight: 1024, right: 416, down: 89, parallax: 53 }
] as const
const mobileDustLayers = [
  { src: hudImages.dustWind, tileWidth: 1024, tileHeight: 512, right: 172, down: 37, parallax: 19,
    textureHeight: 660, tint: Color4.create(1, 0.97, 0.88, 0.95) },
  { src: hudImages.dustGlints, tileWidth: 1024, tileHeight: 512, right: 258, down: 55, parallax: 38,
    textureHeight: 720, tint: Color4.create(1, 0.99, 0.96, 0.92) }
] as const

const dustWindByStage = { 1: 0.62, 2: 1.15, 3: 1.95 } as const
const referenceDustHeight = 1280
const dustTurnScale = 1070

function tileOffset(value: number, tileSize: number) {
  const fraction = value / tileSize
  return fraction - Math.floor(fraction)
}

function createDustRenderer(mobile: boolean) {
  const layers = mobile ? mobileDustLayers : dustLayers
  const tile = { wrapMode: 'repeat', filterMode: 'bi-linear' } as const
  const offsets = layers.map(() => ({ x: 0, y: 0 }))
  let previousPosition: Vector3 | undefined
  let previousForward: Vector3 | undefined
  let previousTime = 0
  let windSpeed: number = dustWindByStage[1]

  return (w: number, h: number, elapsed: number, stage: Stage) => {
    const dt = elapsed - previousTime
    if (dt > 0) {
      previousTime = elapsed
      // Ease between wind speeds while preserving each layer's position.
      windSpeed += (dustWindByStage[stage] - windSpeed) * (1 - Math.exp(-3 * dt))
      let travelX = 0, travelY = 0, turnX = 0, turnY = 0
      const camera = Transform.getOrNull(engine.CameraEntity)
      if (camera) {
        const { position, rotation } = camera
        const forward = Vector3.rotate(Vector3.Forward(), rotation)
        if (previousPosition && previousForward) {
          const right = Vector3.rotate(Vector3.Right(), rotation)
          const up = Vector3.rotate(Vector3.Up(), rotation)
          const delta = Vector3.subtract(position, previousPosition)
          travelX = Vector3.dot(delta, right)
          travelY = Vector3.dot(delta, up)
          const angle = Vector3.dot(previousForward, forward)
          turnX = -Math.atan2(Vector3.dot(previousForward, right), angle)
          turnY = -Math.atan2(Vector3.dot(previousForward, up), angle)
        }
        previousPosition = Vector3.create(position.x, position.y, position.z)
        previousForward = forward
      } else {
        previousPosition = undefined
        previousForward = undefined
      }
      for (const [i, layer] of layers.entries()) {
        const shiftX = travelX * layer.parallax + turnX * dustTurnScale
        const shiftY = travelY * layer.parallax + turnY * dustTurnScale
        // Keep the camera's parallax from cancelling the wind when the player moves with it.
        const wind = dt * layer.right * windSpeed
        const parallax = Math.min(1, wind * 0.42 / Math.max(0.0001, Math.hypot(shiftX, shiftY)))
        offsets[i].x += shiftX * parallax - wind
        offsets[i].y += shiftY * parallax + dt * layer.down * windSpeed
      }
    }

    const viewport = absolute(0, 0, w, h)
    const sparkle = 0.5 + 0.25 * (Math.sin(elapsed * 4.7) + Math.sin(elapsed * 8.2 + 0.9))
    return layers.flatMap((layer, i) => {
      const textureHeight = 'textureHeight' in layer ? layer.textureHeight : referenceDustHeight
      const left = tileOffset(offsets[i].x, layer.tileWidth)
      const horizontalTiles = textureHeight * w / (h * layer.tileWidth)
      const verticalTiles = textureHeight / layer.tileHeight
      const top = Math.ceil(verticalTiles) + tileOffset(offsets[i].y, layer.tileHeight)
      const right = left + horizontalTiles
      const bottom = top - verticalTiles
      const uvs = [left, bottom, left, top, right, top, right, bottom]
      const grain = <UiEntity key={layer.src} uiTransform={viewport} uiBackground={{
        texture: { src: layer.src, ...tile }, textureMode: 'stretch', uvs, color: 'tint' in layer ? layer.tint : undefined
      }} />

      if (!('glints' in layer)) return [grain]
      return [grain, <UiEntity key="dust-glints" uiTransform={viewport} uiBackground={{
        texture: { src: hudImages.dustGlints, ...tile }, textureMode: 'stretch', uvs,
        color: Color4.create(1, 1, 1, 0.25 + 0.73 * sparkle ** 2)
      }} />]
    })
  }
}

const reticleHeightFraction = 0.1075
const mobileReticleHeightFraction = 0.195

function targetReticle(x: number, y: number, size: number, color: Color4) {
  const diameter = size * (90 / 128)
  const tickLength = size * (33 / 128)
  const stroke = size / 16
  const inset = (size - diameter) / 2
  const axis = (size - stroke) / 2
  return <UiEntity uiTransform={absolute(x, y, size, size)}>
    <UiEntity uiTransform={{
      ...absolute(inset, inset, diameter, diameter),
      borderRadius: diameter / 2, borderWidth: stroke, borderColor: color
    }} />
    {rect(axis, 0, stroke, tickLength, color)}
    {rect(axis, size - tickLength, stroke, tickLength, color)}
    {rect(0, axis, tickLength, stroke, color)}
    {rect(size - tickLength, axis, tickLength, stroke, color)}
  </UiEntity>
}

function aimingReticle(game: Encounter, h: number, pixelScale: number) {
  const reticle = game.aimingReticle
  const mobile = isMobile()
  if (!reticle || (!mobile && game.tutorialStep && game.aimStatus === 'blocked')) return null
  const size = h * (mobile ? mobileReticleHeightFraction : reticleHeightFraction)
  const x = reticle.x / pixelScale - size / 2, y = reticle.y / pixelScale - size / 2
  return targetReticle(x, y, size, Color4.create(...reticle.tint, 1))
}

const tutorialControls = { src: hudImages.tutorialControls, wrapMode: 'clamp', filterMode: 'bi-linear' } as const
const controlUvs = {
  mouse: atlas(0, 0, 64, 64, 256, 64),
  mouseLeft: atlas(64, 0, 64, 64, 256, 64),
  cursor: atlas(128, 0, 28, 28, 256, 64)
}
const tutorialKeys = [['W', 36, 0], ['A', 0, 32], ['S', 36, 32], ['D', 72, 32], ['F', 137, 0]] as const
const tutorialTextColor = Color4.White()
const tutorialKeyPlate = {
  ...actionButtonPlate,
  // Skip the metallic highlight so the face tints evenly to charcoal.
  uvs: atlas(0, 128, 240, 51),
  color: Color4.create(0.094, 0.122, 1, 1)
}
const dashTextColor = Color4.create(1, 0.55, 0.12, 1)
const tutorialClickColor = Color4.create(0.95, 0.16, 0.23, 1)
const tutorialBanners = {
  weakPoint: 'HIT THE <color=#FF5559>RED</color> WEAK POINT',
  vial: 'PICK UP THE <color=#FFE793>POWER-UP</color>',
  ultimate: 'FIRE AN ULTIMATE'
}
const mobileTutorialBanners = {
  weakPoint: 'Tap E to Attack',
  vial: tutorialBanners.vial,
  ultimate: 'TAP E TO FIRE YOUR ULTIMATE'
}
const tutorialFollowupSeconds = 5
const tutorialFollowups = ["DODGE BOSS' ATTACKS", 'KILL THE BOSS AND CLAIM YOUR VICTORY']

function tutorialFollowupPrompt(age?: number) {
  if (age === undefined) return
  const index = Math.floor(age / tutorialFollowupSeconds)
  return index === 0 && isMobile() ? 'TAP F TO DASH' : tutorialFollowups[index]
}
const aimHints = {
  ready: { label: 'READY', width: 72 },
  cooldown: { label: 'COOLDOWN', width: 125 },
  far: { label: 'TOO FAR', width: 91 },
  blocked: { label: 'CLEAR YOUR VIEW', width: 192 }
}

function controlIcon(kind: keyof typeof controlUvs, x: number, y: number, size: number, color?: Color4) {
  return <UiEntity uiTransform={absolute(x, y, size, size)}
    uiBackground={{ texture: tutorialControls, textureMode: 'stretch', uvs: controlUvs[kind], color }} />
}

function tutorialKeycap(label: string, x: number, y: number, width: number, height: number) {
  return <UiEntity key={label} uiTransform={absolute(x, y, width, height)} uiBackground={tutorialKeyPlate}>
    {shadowedText(label, 0, 0, width, height, height * 0.70, tutorialTextColor)}
  </UiEntity>
}

function learnPanel(game: Encounter, w: number, h: number, s: number) {
  const mobile = isMobile()
  const width = menuPanelWidth * s
  const frameTop = panelCloseSize * s / 2
  const bodyX = 110 * s, bodyY = 90 * s, gap = 18 * s, columnWidth = (width - bodyX * 2 - gap) / 2
  const headerHeight = 42 * s, rowHeight = 64 * s, columnHeight = headerHeight + rowHeight * 7
  const height = bodyY + columnHeight + 28 * s
  const panelHeight = height + 2 * frameTop
  const speedIncrease = Math.round((speedBoostScale - 1) * 100)
  const key = (label: string) => tutorialKeycap(label, 27 * s, 15 * s, 34 * s, 32 * s)
  const marker = (tint: readonly [number, number, number]) =>
    targetReticle(15 * s, 3 * s, 58 * s, Color4.create(...tint, 1))
  const row = (index: number, label: string, detail: string, visual?: ReactEcs.JSX.Element, color = white) => {
    const labelX = (visual ? 92 : 20) * s
    const labelWidth = columnWidth - labelX - 18 * s
    return <UiEntity uiTransform={absolute(0, headerHeight + rowHeight * index, columnWidth, rowHeight)}>
      {rect(18 * s, 0, columnWidth - 36 * s, s, cardRule)}
      {visual}
      {shadowedText(label, labelX, 11 * s, labelWidth, 22 * s, 20 * s, color, 'middle-left')}
      {text(detail, labelX, 33 * s, labelWidth, 20 * s, 15.4 * s, cardStatLabel, 'middle-left')}
    </UiEntity>
  }

  const controls = mobile ? [
    row(0, 'MOVE', 'Drag the on-screen joystick'),
    row(1, 'DASH', 'Tap F on the right to dodge'),
    row(2, 'FIRE', 'Tap E when the reticle is green'),
    row(3, 'ZOOM', 'Hold 1 to zoom in or 2 to zoom out'),
    row(4, 'ORBIT CAMERA', 'Hold 3 to orbit left or 4 to orbit right'),
    row(5, 'CAMERA BUTTONS', 'Tap + to reveal buttons 1 through 4')
  ] : [
    row(0, 'MOVE', 'Move around the arena', <UiEntity uiTransform={absolute(5 * s, 7 * s, 80 * s, 49 * s)}>
      {tutorialKeycap('W', 27 * s, 0, 25 * s, 23 * s)}
      {['A', 'S', 'D'].map((label, index) => tutorialKeycap(label, index * 27 * s, 25 * s, 25 * s, 23 * s))}
    </UiEntity>),
    row(1, 'DASH', 'Dodge the boss’s attacks', key('F')),
    row(2, 'AIM', 'Move the cursor onto the boss', controlIcon('cursor', 28 * s, 17 * s, 31 * s)),
    row(3, 'FIRE', 'Left-click on a ready target', <UiEntity uiTransform={absolute(18 * s, 6 * s, 51 * s, 51 * s)}>
      {controlIcon('mouse', 0, 0, 51 * s)}
      {controlIcon('mouseLeft', 0, 0, 51 * s, tutorialClickColor)}
    </UiEntity>),
    row(4, 'ZOOM IN', 'Hold to zoom closer', key('1')),
    row(5, 'ZOOM OUT', 'Hold to zoom farther', key('2')),
    row(6, 'ORBIT CAMERA', 'Hold 3 or 4, or left-drag sideways', <UiEntity uiTransform={absolute(9 * s, 15 * s, 70 * s, 32 * s)}>
      {tutorialKeycap('3', 0, 0, 33 * s, 32 * s)}
      {tutorialKeycap('4', 37 * s, 0, 33 * s, 32 * s)}
    </UiEntity>)
  ]

  const surface = <UiEntity uiTransform={absolute(0, frameTop, width, height)}>
    {slantedPanelSurface(width, height, s, menuPanelTrim)}
  </UiEntity>
  return panel(w, h, width, panelHeight, <UiEntity uiTransform={absolute(0, 0, width, panelHeight)}>
    <UiEntity uiTransform={absolute(0, frameTop, width, height)}>
      {shadowedText('LEARN', bodyX, 18 * s, width - bodyX * 2, 52 * s, 45 * s, gold, 'middle-left')}
      {inset(bodyX, bodyY, columnWidth, headerHeight + rowHeight * controls.length, s,
        shadowedText('CONTROLS', 18 * s, 0, columnWidth - 36 * s, headerHeight, 20 * s, gold, 'middle-left'),
        ...controls)}
      {inset(bodyX + columnWidth + gap, bodyY, columnWidth, columnHeight, s,
        shadowedText('TARGETS & POWER-UPS', 18 * s, 0, columnWidth - 36 * s, headerHeight, 20 * s, gold, 'middle-left'),
        row(0, 'READY', 'In range with a clear shot', marker(reticleTints.ready), Color4.create(...reticleTints.ready, 1)),
        row(1, 'COOLDOWN', 'Weapon is recharging', marker(reticleTints.cooldown),
          Color4.create(...reticleTints.cooldown, 1)),
        row(2, 'TOO FAR / BLOCKED', 'Get closer or clear your view',
          marker(reticleTints.unavailable)),
        row(3, 'WEAK POINT', mobile ? 'Locks on to a clear red weak point' : 'Aim at the part glowing red',
          marker([1, 0.33, 0.35]), Color4.fromHexString('#FF5559')),
        row(4, 'POWER-UP', 'Collect a vial to charge up', <UiEntity uiTransform={absolute(7 * s, 6 * s, 73 * s, 52 * s)}>
          <UiEntity uiTransform={absolute(0, 12 * s, 28 * s, 28 * s)} uiBackground={{
            texture: { src: tutorialTrailTexture }, textureMode: 'stretch', color: { ...tutorialTrailColor, a: 1 }
          }} />
          <UiEntity uiTransform={absolute(24 * s, 0, 49 * s, 49 * s)}
            uiBackground={{ texture: vialTexture, textureMode: 'stretch', uvs: vialUvs.flame }} />
        </UiEntity>, gold),
        row(5, 'ULTIMATE', mobile ? 'Tap E at ULT READY' : 'Left-click at ULT READY',
          <UiEntity uiTransform={absolute(19 * s, 7 * s, 50 * s, 50 * s)}>
          <UiEntity uiTransform={absolute(0, 0, 50 * s, 50 * s)}
            uiBackground={{ texture: weaponBadgeTexture, textureMode: 'stretch', uvs: weaponBadgeUvs[weaponBadgeTile.flame] }} />
          <UiEntity uiTransform={absolute(0, 0, 50 * s, 50 * s)}
            uiBackground={{ texture: ultimateBadgeTexture, textureMode: 'stretch' }} />
        </UiEntity>, gold),
        row(6, 'SPEED BOOST', `Grab the bolt for +${speedIncrease}% speed (${speedBoostSeconds}s)`,
          <UiEntity uiTransform={absolute(18 * s, 6 * s, 52 * s, 52 * s)}
            uiBackground={game.startupImageReady(hudImages.speedBoost)
              ? { texture: { src: hudImages.speedBoost }, textureMode: 'stretch' } : undefined} />, speedNoticeTint))}
    </UiEntity>
    {panelCloseButton(game, width, frameTop, s, () => game.toggleLearn())}
  </UiEntity>, surface)
}

function instructionY(h: number, s: number) {
  return h - (weaponBadgeBottomInset + weaponBadgeSize + 77) * s
}

function instructionWord(value: string, w: number, h: number, s: number, color = tutorialTextColor, offsetY = 0) {
  return shadowedText(value, 0, instructionY(h, s) - 18 * s + offsetY, w, 36 * s, 22 * s, color)
}

function aimInstruction(w: number, h: number, s: number) {
  const leftWidth = 125 * s, rightWidth = 108 * s, cursorSize = 24 * s, gap = 5 * s
  const width = leftWidth + rightWidth + cursorSize + 2 * gap, height = 36 * s
  return <UiEntity uiTransform={absolute((w - width) / 2, instructionY(h, s) - height / 2, width, height)}>
    {shadowedText('AIM YOUR', 0, 0, leftWidth, height, 22 * s, tutorialTextColor, 'middle-right')}
    {controlIcon('cursor', leftWidth + gap, (height - cursorSize) / 2, cursorSize)}
    {shadowedText('TO BOSS', leftWidth + cursorSize + 2 * gap, 0, rightWidth, height, 22 * s,
      tutorialTextColor, 'middle-left')}
  </UiEntity>
}

const powerUpNoticeSeconds = 1.15
const speedNoticeTint = Color4.create(1, 0.78, 0.96, 1)
const healthNoticeTint = Color4.create(1, 0.80, 0.80, 1)

function powerUpHud(game: Encounter, w: number, h: number, scale: number) {
  const notice = game.powerUpNotice
  if (!notice) return null
  const age = game.uiTime - notice.when
  if (age >= powerUpNoticeSeconds) return null
  const opacity = clamp01((powerUpNoticeSeconds - age) / 0.26)
  const speed = notice.kind === 'speed'
  const tint = speed ? speedNoticeTint : healthNoticeTint
  const offsetY = tutorialFollowupPrompt(game.tutorialFollowupAge) ? 36 * scale : 0
  return instructionWord(speed ? 'SPEEDBOOST' : 'HEALTH', w, h, scale, Color4.create(tint.r, tint.g, tint.b, opacity), offsetY)
}

function reticleHint(game: Encounter, status: NonNullable<Encounter['aimStatus']>,
  w: number, h: number, s: number, pixelScale: number) {
  const hint = aimHints[status]
  if (isMobile()) {
    const tint = status === 'cooldown' ? reticleTints.cooldown : reticleTints.unavailable
    return instructionWord(hint.label, w, h, s, Color4.create(...tint, 1), 33 * s)
  }
  const pointer = game.aimingReticle
  if (!pointer) return null
  const ready = status === 'ready'
  const showMouse = ready
  const mouseSize = 46 * s
  const hintHeight = showMouse ? mouseSize : 34 * s
  const blink = game.uiTime % 0.85
  const clickColor = blink >= 0.2 && blink < 0.53 ? tutorialClickColor : tutorialTextColor
  const labelWidth = hint.width * s
  const labelX = showMouse ? mouseSize : 0
  const width = labelX + labelWidth, margin = 12 * s
  const x = pointer.x / pixelScale, gap = h * reticleHeightFraction / 2 + 9 * s
  const onRight = x + gap + width <= w - margin
  const left = onRight ? x + gap : Math.max(margin, x - gap - width)
  const top = Math.max(margin, Math.min(h - hintHeight - margin, pointer.y / pixelScale - hintHeight / 2))
  return <UiEntity uiTransform={absolute(left, top, width, hintHeight)}>
    {showMouse ? controlIcon('mouse', 0, 0, mouseSize) : null}
    {showMouse ? controlIcon('mouseLeft', 0, 0, mouseSize, clickColor) : null}
    {shadowedText(hint.label, labelX, 0, labelWidth, hintHeight, 17 * s,
      ready ? tutorialTextColor : Color4.create(...pointer.tint, 1))}
  </UiEntity>
}

function combatGuide(game: Encounter, w: number, h: number, s: number, pixelScale: number) {
  const step = game.tutorialStep
  if (!step) {
    const rejected = game.rejectedShotStatus
    const hint = rejected ? reticleHint(game, rejected, w, h, s, pixelScale) : null
    const followup = tutorialFollowupPrompt(game.tutorialFollowupAge)
    if (!followup) return hint
    return <UiEntity uiTransform={absolute(0, 0, w, h)}>
      {instructionWord(followup, w, h, s)}
      {hint}
    </UiEntity>
  }

  const mobile = isMobile()
  if (step === 'opening' && !game.tutorialMoved) {
    if (mobile) return instructionWord('USE THE JOYSTICK TO MOVE', w, h, s)
    const player = game.tutorialPlayerAnchor
    const width = 184 * s, height = 64 * s, keyWidth = 34 * s, keyHeight = 28 * s
    const playerX = player.x * w, gap = 42 * s, margin = 12 * s
    const x = playerX + gap + width <= w - margin ? playerX + gap : Math.max(margin, playerX - gap - width)
    const keyBeatSeconds = 0.32
    const cycle = game.uiTime % (tutorialKeys.length * keyBeatSeconds)
    const pressedKey = Math.floor(cycle / keyBeatSeconds)
    const compression = Math.sin(Math.PI * clamp01((cycle - pressedKey * keyBeatSeconds) / 0.24))
    return <UiEntity uiTransform={absolute(x, player.y * h - height / 2, width, height)}>
      {tutorialKeys.map(([key, leftInset, topInset], i) => {
        const press = i === pressedKey ? compression : 0
        const scale = 1 - 0.20 * press
        const w = keyWidth * scale, h = keyHeight * scale
        const left = leftInset * s + (keyWidth - w) / 2
        const top = topInset * s + (keyHeight - h) / 2 + 2 * s * press
        return tutorialKeycap(key, left, top, w, h)
      })}
      {shadowedText('DASH', 124 * s, 37 * s, 60 * s, 26 * s, 17 * s, dashTextColor)}
    </UiEntity>
  }

  const status = mobile ? game.rejectedShotStatus : game.aimingReticle ? game.aimStatus : undefined
  const banner = step === 'opening' ? undefined : (mobile ? mobileTutorialBanners : tutorialBanners)[step]
  const instruction = banner ? instructionWord(banner, w, h, s)
    : mobile ? instructionWord('TAP E TO FIRE', w, h, s)
    : status ? null : aimInstruction(w, h, s)
  return <UiEntity uiTransform={absolute(0, 0, w, h)}>
    {instruction}
    {status ? reticleHint(game, status, w, h, s, pixelScale) : null}
  </UiEntity>
}

const loadingBarTexture = { src: hudImages.loadingBar, wrapMode: 'clamp', filterMode: 'bi-linear' } as const
const loadingBarSegments = 16
const loadingFrameWidth = 512, loadingFrameHeight = 28
const loadingAtlasWidth = 1024, loadingAtlasHeight = 512
// The left column holds the bar at each fill count. The right column isolates its newest chevron.
const loadingFrames = Array.from({ length: loadingBarSegments + 1 }, (_, i) =>
  atlas(0, i * loadingFrameHeight, loadingFrameWidth, loadingFrameHeight, loadingAtlasWidth, loadingAtlasHeight))
const loadingHighlights = Array.from({ length: loadingBarSegments }, (_, i) =>
  atlas(loadingFrameWidth, i * loadingFrameHeight, loadingFrameWidth, loadingFrameHeight,
    loadingAtlasWidth, loadingAtlasHeight))
const loadingHighlightSeconds = 0.16
type LoadingBarAnimation = { filled: number; changedAt: number }

function loadingBar(left: number, top: number, width: number, height: number, percent: number,
  time: number, animation: LoadingBarAnimation) {
  const filled = Math.floor(percent * loadingBarSegments / 100)
  if (filled !== animation.filled) {
    animation.changedAt = filled > animation.filled ? time : -Infinity
    animation.filled = filled
  }
  const highlight = clamp01(1 - (time - animation.changedAt) / loadingHighlightSeconds)
  return <UiEntity uiTransform={absolute(left, top, width, height)} uiBackground={{
    texture: loadingBarTexture, textureMode: 'stretch', uvs: loadingFrames[filled]
  }}>
    {filled > 0 && highlight > 0 ? <UiEntity uiTransform={{ ...absolute(0, 0, width, height), opacity: highlight ** 2 }}
      uiBackground={{ texture: loadingBarTexture, textureMode: 'stretch', uvs: loadingHighlights[filled - 1] }} /> : null}
  </UiEntity>
}

const continuePromptFadeSeconds = 2.4

function startupScreen(game: Encounter, progress: number, w: number, h: number, scale: number,
  barAnimation: LoadingBarAnimation) {
  const openingProgress = game.startupOpeningProgress
  if (openingProgress !== undefined) {
    const barHeight = h * (0.5 - (0.5 - (isMobile() ? 0.10 : letterboxFraction)) * smoothstep(openingProgress))
    return blackBars(w, h, scale, barHeight)
  }
  const width = 650 * scale
  const left = (w - width) / 2
  const logoWidth = isMobile() ? Math.min(790 * scale, w * 0.78) : 790 * scale
  const logoHeight = logoWidth / 4
  const top = (h - logoHeight - 116 * scale) / 2
  const trackTop = top + logoHeight + 24 * scale
  const trackWidth = 570 * scale
  const trackLeft = (w - trackWidth) / 2
  const trackHeight = 29 * scale
  const trackCenterY = trackTop + trackHeight / 2
  const trackBottom = trackTop + trackHeight
  const promptHeight = 40 * scale
  const ready = game.startupReady
  const platform = getPlatform()
  const mobile = platform === 'mobile'
  const promptAlpha = 0.85 + 0.15 * Math.cos(game.uiTime * 2 * Math.PI / continuePromptFadeSeconds)
  const percent = Math.floor(clamp01(progress) * 100)
  return <UiEntity key="startup-loading" uiTransform={absolute(0, 0, w, h, ready)} uiBackground={{ color: letterboxBlack }}
    onMouseDown={ready ? () => game.confirmStartup() : undefined}>
    <UiEntity uiTransform={absolute(0, 0, w, h)}>
      {game.startupImageReady(hudImages.logo)
        ? <UiEntity uiTransform={absolute((w - logoWidth) / 2, top, logoWidth, logoHeight)}
          uiBackground={{ texture: { src: hudImages.logo }, textureMode: 'stretch' }} />
        : shadowedText('BACKFIRE', (w - logoWidth) / 2, top, logoWidth, logoHeight, 92 * scale, gold)}
      {ready
        ? text(mobile ? 'Tap Anywhere to Continue' : 'Click Anywhere to Continue',
          left, trackCenterY - promptHeight / 2, width, promptHeight, 26 * scale, { ...gold, a: promptAlpha })
        : game.startupImageReady(hudImages.loadingBar)
          ? loadingBar(trackLeft, trackTop, trackWidth, trackHeight, percent, game.uiTime, barAnimation)
          : <UiEntity uiTransform={absolute(trackLeft, trackTop, trackWidth, trackHeight)}>
            {rect(0, 0, trackWidth, trackHeight, darkText)}
            {rect(0, 0, trackWidth * percent / 100, trackHeight, gold)}
          </UiEntity>}
      {platform === 'desktop' || platform === 'web'
        ? shadowedText('Press U for better view', left, trackBottom + 23 * scale, width, promptHeight, 26 * scale) : null}
    </UiEntity>
  </UiEntity>
}

function smoothstep(progress: number) {
  return progress * progress * (3 - 2 * progress)
}

function letterbox(w: number, h: number, scale: number, progress: number, subtitle?: string) {
  if (progress >= 1) return null
  return blackBars(w, h, scale, h * (isMobile() ? 0.10 : letterboxFraction) * (1 - smoothstep(progress)), subtitle)
}

function blackBars(w: number, h: number, scale: number, barHeight: number, subtitle?: string) {
  return <UiEntity key="cinematic-letterbox" uiTransform={absolute(0, 0, w, h)}>
    {rect(0, 0, w, barHeight, letterboxBlack)}
    {rect(0, h - barHeight, w, barHeight, letterboxBlack)}
    {subtitle ? text(subtitle, 0, h - barHeight, w, barHeight * 0.6, 30 * scale) : null}
  </UiEntity>
}

function encounterHud(game: Encounter, w: number, h: number, scale: number, pixelScale: number) {
  if (game.progress.starting) {
    const width = 510 * scale, height = 106 * scale
    return panel(w, h, width, height, <UiEntity uiTransform={absolute(0, 0, width, height)}>
      {shadowedText(game.progress.connectionStatus, 22 * scale, 24 * scale, width - 44 * scale, 55 * scale, 23 * scale)}
    </UiEntity>)
  }
  if (game.phase === 'INTRO' && !game.showWelcome) {
    return letterbox(w, h, scale, game.introRevealProgress, game.introSubtitle)
  }
  const resultReveal = game.resultRevealProgress
  const { menu } = game.progress
  if (!menu && game.selecting && game.cards.length === 3) return <CardPicker game={game} width={w} height={h} s={scale} />
  const backdropAge = game.showResult ? game.resultAge - resultPanelRevealSeconds : game.welcomeAge ?? 0
  const backdrop = isMobile() ? mobileModalBackdrop : modalBackdrop
  const backdropOpacity = game.showResult ? backdrop.a : isMobile() ? 0.43 : welcomeBackdropOpacity
  const dim = menu ? 0 : backdropOpacity * smoothstep(clamp01(backdropAge / panelBackdropFadeSeconds))
  if (menu || game.showWelcome || game.showResult || resultReveal !== undefined) return <UiEntity uiTransform={absolute(0, 0, w, h)}>
    {dim > 0 ? rect(0, 0, w, h, { ...backdrop, a: dim }) : null}
    {resultReveal !== undefined ? letterbox(w, h, scale, resultReveal) : null}
    {menu === 'leaderboard' ? leaderboard(game, w, h, scale) : menu === 'upgrades' ?
      <UpgradePanel game={game} w={w} h={h} s={scale} /> : game.showWelcome ? welcomePanel(game, w, h, scale * resultPanelScale)
        : game.showResult ? result(game, w, h, scale * resultPanelScale, pixelScale) : null}
  </UiEntity>
  if (game.combat && game.loadout) return <UiEntity key="combat-hud" uiTransform={absolute(0, 0, w, h)}>
    {weaponBadge(game, game.loadout.player, w, h, scale)}
    {aimingReticle(game, h, pixelScale)}
    {combatGuide(game, w, h, scale, pixelScale)}
    {powerUpHud(game, w, h, scale)}
  </UiEntity>
  return null
}

export function setupEncounterHud(game: Encounter) {
  const mobile = isMobile()
  const blowingDust = createDustRenderer(mobile)
  const loadingBarAnimation: LoadingBarAnimation = { filled: 0, changedAt: -Infinity }
  ReactEcsRenderer.setUiRenderer(() => {
    const { w, h, scale, pixelScale } = layout()
    const progress = game.startupProgress
    if (progress !== undefined) return startupScreen(game, progress, w, h, scale, loadingBarAnimation)
    const showCorners = (game.phase !== 'INTRO' || game.showWelcome) && game.resultRevealProgress === undefined
    const showTrophy = showCorners && hasTrophy(game)
    const showLearn = showCorners && game.learnOpen
    // Mount a fresh root so combat cannot inherit the loading screen's pointer target.
    return <UiEntity key="arena-hud" uiTransform={absolute(0, 0, w, h)}>
      {blowingDust(w, h, game.uiTime, game.stage)}
      {showLearn ? learnPanel(game, w, h, scale) : encounterHud(game, w, h, scale, pixelScale)}
      {showLearn ? null : roundTitle(game, w, h, scale)}
      {showLearn ? null : roundBadges(game, w, scale, pixelScale)}
      {showCorners ? currencyHud(game, w, h, scale) : null}
      {showTrophy ? trophy(game, w, h, scale) : null}
      {showCorners ? learnButton(game, w, h, scale, showTrophy) : null}
    </UiEntity>
  }, { virtualWidth: 1920, virtualHeight: 1080, screenInset: isMobile() ? 'none' : 'device' })
}

