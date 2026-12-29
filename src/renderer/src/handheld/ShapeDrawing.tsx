/*
 * Plain drawings of what each screen-shape choice does. They show a sample picture on a 640 by 480 screen, the size this
 * app fits pictures to. The handheld's own screen may be another size. Colours follow the text colour, so they work in
 * light and dark themes.
 */

export type ShapeChoice = 'leave' | 'original' | 'fill' | 'integer'

/** One short plain sentence under each choice. */
export const SHAPE_CAPTION: Record<ShapeChoice, string> = {
  leave: "Keeps the handheld's own setting.",
  original: "Keeps the picture's own shape. Black bars may show at the sides.",
  fill: 'Stretches the picture to the whole screen. Shapes may look wider or taller.',
  integer: 'Each pixel becomes a whole number of screen pixels, so they stay even. Black borders may show.'
}

export function ShapeDrawing({ choice }: { choice: ShapeChoice }) {
  return (
    <svg className="shape-drawing" viewBox="0 0 640 480" aria-hidden="true" focusable="false">
      <rect className="shape-screen" x="1" y="1" width="638" height="478" />
      {choice === 'leave' && <rect className="shape-leave" x="60" y="60" width="520" height="360" />}
      {choice === 'original' && <rect className="shape-picture" x="80" y="0" width="480" height="480" />}
      {choice === 'fill' && <rect className="shape-picture" x="0" y="0" width="640" height="480" />}
      {choice === 'integer' && (
        <g>
          <rect className="shape-picture" x="120" y="40" width="400" height="400" />
          {[1, 2, 3, 4, 5, 6, 7].map((step) => (
            <g key={step}>
              <line className="shape-pixel" x1={120 + step * 50} y1="40" x2={120 + step * 50} y2="440" />
              <line className="shape-pixel" x1="120" y1={40 + step * 50} x2="520" y2={40 + step * 50} />
            </g>
          ))}
        </g>
      )}
    </svg>
  )
}
