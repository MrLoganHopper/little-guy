// The voice panel's hand-drawn outline: a wobbly rounded card in Little
// Guy's blue, with a second faint outline as a drawn shadow. rough.js
// generates the paths once per size with a fixed seed, so the line never
// jitters while the panel is open.

import { memo, useMemo } from 'react'
import { roundedRectPath, seedFor, shapes } from '../draw/ink'

interface Props {
  width: number
  height: number
  stroke: string
  fill: string
  radius?: number
}

const PAD = 8 // room for the wobble outside the box

export const RoughFrame = memo(function RoughFrame({ width, height, stroke, fill, radius = 28 }: Props) {
  const paths = useMemo(() => {
    const d = roundedRectPath(PAD, PAD, width, height, radius)
    const shadow = shapes.path(roundedRectPath(PAD + 3, PAD + 5, width, height, radius), {
      seed: seedFor('voice-panel-shadow'),
      roughness: 1.2,
      bowing: 0.6,
      stroke,
      strokeWidth: 3,
      disableMultiStroke: true
    })
    const main = shapes.path(d, {
      seed: seedFor('voice-panel'),
      roughness: 1.1,
      bowing: 0.6,
      stroke,
      strokeWidth: 3,
      fill,
      fillStyle: 'solid'
    })
    return { shadow, main }
  }, [width, height, stroke, fill, radius])

  return (
    <svg
      className="voice-frame"
      width={width + PAD * 2}
      height={height + PAD * 2}
      style={{ left: -PAD, top: -PAD }}
      aria-hidden
    >
      <g opacity={0.15}>
        {paths.shadow.map((p, i) => (
          <path key={`s${i}`} d={p.d} fill="none" stroke={p.stroke} strokeWidth={p.strokeWidth} strokeLinecap="round" />
        ))}
      </g>
      {paths.main.map((p, i) =>
        p.isFill ? (
          <path key={`f${i}`} d={p.d} fill={p.fill} stroke="none" />
        ) : (
          <path key={`m${i}`} d={p.d} fill="none" stroke={p.stroke} strokeWidth={p.strokeWidth} strokeLinecap="round" strokeLinejoin="round" />
        )
      )}
    </svg>
  )
})
