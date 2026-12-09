// Renders built strokes and captions as SVG. Everything from beats up to
// `beat` is shown; each element animates once, when it first appears.

import type { CSSProperties } from 'react'
import type { Caption, Stroke } from './build'

interface Props {
  strokes: Stroke[]
  captions: Caption[]
  beat: number
  /** Skip pressed: show the rest right away instead of tracing it. */
  instant: boolean
  font: string
}

function timing(delay: number, duration: number, instant: boolean): CSSProperties {
  return { animationDelay: `${instant ? 0 : delay}ms`, animationDuration: `${instant ? 120 : duration}ms` }
}

export function InkLayer({ strokes, captions, beat, instant, font }: Props) {
  return (
    <>
      {strokes
        .filter((s) => s.beat <= beat)
        .map((s) => (
          <g key={s.key}>
            {s.wipe && (
              <rect
                className="ink-wipe"
                x={s.wipe.x}
                y={s.wipe.y}
                width={s.wipe.width}
                height={s.wipe.height}
                rx={4}
                fill={s.wipe.color}
                style={timing(s.delay, s.duration, instant)}
              />
            )}
            {s.paths.map((p, i) => (
              <path
                key={i}
                d={p.d}
                className={p.isFill ? 'ink-fill' : 'ink-stroke'}
                pathLength={p.isFill ? undefined : 1}
                stroke={p.isFill ? 'none' : p.stroke}
                strokeWidth={p.strokeWidth}
                fill={p.isFill ? p.fill : 'none'}
                style={timing(s.delay, s.duration, instant)}
              />
            ))}
          </g>
        ))}
      {captions
        .filter((c) => c.beat <= beat)
        .map((c) => {
          const lineH = c.lines.length > 1 ? 22 : c.height
          const x = c.align === 'middle' ? c.x + c.width / 2 : c.x + 6
          return (
            <g key={c.key} className="ink-caption" style={timing(c.delay, 260, instant)}>
              {c.backdrop && <rect x={c.x} y={c.y} width={c.width} height={c.height} rx={6} className="ink-backdrop" />}
              <text
                x={x}
                y={c.y + (c.lines.length > 1 ? 16 : c.height * 0.72)}
                fill={c.color}
                fontSize={c.fontSize}
                fontFamily={font}
                fontWeight={c.bold ? 700 : 400}
                textAnchor={c.align}
              >
                {c.lines.map((line, i) => (
                  <tspan key={i} x={x} dy={i === 0 ? 0 : lineH}>
                    {line}
                  </tspan>
                ))}
              </text>
            </g>
          )
        })}
    </>
  )
}
