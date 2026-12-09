// Full-screen, click-through SVG for marks on real controls, plus the
// circle you drew when using "circle to ask".

import type { Pt } from '@shared/drawing'
import type { BuiltInk } from './build'
import { InkLayer } from './InkLayer'
import { smoothPath } from './ink'

interface Props {
  built: BuiltInk | null
  beat: number
  instant: boolean
  font: string
  width: number
  height: number
}

export function ScreenInk({ built, beat, instant, font, width, height }: Props) {
  if (!built) return null
  return (
    <svg className="ink-screen" width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
      <InkLayer strokes={built.strokes} captions={built.captions} beat={beat} instant={instant} font={font} />
    </svg>
  )
}

/** The stroke you drew around something you asked about. */
export function UserInk({ points, color, width, height }: { points: Pt[]; color: string; width: number; height: number }) {
  return (
    <svg className="ink-screen" width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
      <path d={smoothPath(points)} fill="none" stroke={color} strokeWidth={4} strokeLinecap="round" strokeLinejoin="round" opacity={0.85} />
    </svg>
  )
}
