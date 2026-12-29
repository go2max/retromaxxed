/*
 * A small drawing of the kind of screen effect a preset is. Drawn here, from plain shapes, never a screenshot. The kind is
 * read from the preset's name only, so an unclear name gets the plain drawing and says so. Colours follow the text colour.
 */

export type EffectKind = 'scanlines' | 'lcd' | 'smoothing' | 'other'

/** The kind of effect, judged from the preset's name only. Names that say nothing clear are "other". */
export function effectKind(name: string): EffectKind {
  const lower = name.toLowerCase()
  if (/scan/.test(lower)) return 'scanlines'
  if (/lcd|grid|matrix/.test(lower)) return 'lcd'
  if (/smooth|bilinear|xbr|hq|sabr|2xsai|blur/.test(lower)) return 'smoothing'
  return 'other'
}

/** One short plain sentence under each kind. Says it is judged from the name, because the app has not tried the preset. */
export const EFFECT_KIND_CAPTION: Record<EffectKind, string> = {
  scanlines: 'Dark lines between the picture rows, like an old TV. Judged from the name.',
  lcd: 'A grid of dark lines between the pixels, like an old handheld screen. Judged from the name.',
  smoothing: 'Softens the edges of the pixels. Judged from the name.',
  other: 'The kind of effect is not clear from the name. Try it on a game before you keep it.'
}

export function EffectDrawing({ kind }: { kind: EffectKind }) {
  return (
    <svg className="shape-drawing effect-drawing" viewBox="0 0 640 480" aria-hidden="true" focusable="false">
      <rect className="shape-screen" x="1" y="1" width="638" height="478" />
      <rect className="shape-picture" x="40" y="40" width="560" height="400" />
      {kind === 'scanlines' && (
        <g>
          {Array.from({ length: 16 }, (_, row) => (
            <line key={row} className="effect-line" x1="40" y1={40 + row * 25 + 12} x2="600" y2={40 + row * 25 + 12} />
          ))}
        </g>
      )}
      {kind === 'lcd' && (
        <g>
          {Array.from({ length: 13 }, (_, step) => (
            <line key={`v${step}`} className="effect-line" x1={40 + step * 46} y1="40" x2={40 + step * 46} y2="440" />
          ))}
          {Array.from({ length: 9 }, (_, step) => (
            <line key={`h${step}`} className="effect-line" x1="40" y1={40 + step * 50} x2="600" y2={40 + step * 50} />
          ))}
        </g>
      )}
      {kind === 'smoothing' && (
        <g>
          <polyline className="effect-line effect-stairs" points="120,380 200,380 200,300 280,300 280,220 360,220 360,140 440,140 440,100 520,100" />
          <path className="effect-line effect-curve" d="M120 380 C 200 340, 240 260, 300 230 S 420 120, 520 100" />
        </g>
      )}
      {kind === 'other' && <rect className="effect-line effect-unknown" x="40" y="40" width="560" height="400" />}
    </svg>
  )
}
