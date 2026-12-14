// Turns drawing shapes into hand-drawn SVG paths with rough.js.
//
// rough.js only does the math here (no DOM): we ask it for path strings and
// render them ourselves, so React stays in charge and we can animate each
// stroke being drawn with stroke-dashoffset.

import rough from 'roughjs'
import type { Drawable, Options } from 'roughjs/bin/core'
import type { Ink } from '@shared/drawing'
import type { Settings } from '@shared/settings'

export interface InkPath {
  d: string
  stroke: string
  strokeWidth: number
  fill?: string
  /** Fills fade in; strokes are traced like a pen. */
  isFill: boolean
}

const gen = rough.generator()

/** Same id -> same wobble, so a drawing never jitters when React re-renders. */
export function seedFor(id: string): number {
  let h = 2166136261
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619)
  return (Math.abs(h) % 2 ** 31) + 1
}

export function inkColor(settings: Settings, ink: Ink | undefined, fallback: string): string {
  return ink ? settings.draw.colors[ink] ?? fallback : fallback
}

/** Readable text color for an ink (yellow text on white is unreadable). */
export function textColor(settings: Settings, ink: Ink | undefined, fallback: string): string {
  if (ink === 'yellow') return settings.theme.bubbleText
  return inkColor(settings, ink, fallback)
}

export function baseOptions(settings: Settings, id: string, stroke: string, extra: Options = {}): Options {
  return {
    seed: seedFor(id),
    roughness: settings.draw.roughness,
    stroke,
    strokeWidth: settings.draw.strokeWidth,
    bowing: 1.2,
    ...extra
  }
}

export function toInk(drawable: Drawable): InkPath[] {
  return gen.toPaths(drawable).map((p) => {
    const isFill = !!p.fill && p.fill !== 'none' && (p.stroke === 'none' || !p.stroke)
    return { d: p.d, stroke: p.stroke, strokeWidth: p.strokeWidth, fill: p.fill, isFill }
  })
}

export const shapes = {
  rect: (x: number, y: number, w: number, h: number, o: Options) => toInk(gen.rectangle(x, y, w, h, o)),
  ellipse: (cx: number, cy: number, w: number, h: number, o: Options) => toInk(gen.ellipse(cx, cy, w, h, o)),
  line: (x1: number, y1: number, x2: number, y2: number, o: Options) => toInk(gen.line(x1, y1, x2, y2, o)),
  poly: (points: [number, number][], o: Options) => toInk(gen.polygon(points, o)),
  open: (points: [number, number][], o: Options) => toInk(gen.linearPath(points, o)),
  curve: (points: [number, number][], o: Options) => toInk(gen.curve(points, o)),
  path: (d: string, o: Options) => toInk(gen.path(d, o))
}

/** SVG path data for a rounded rectangle (rough.js then wobbles it). */
export function roundedRectPath(x: number, y: number, w: number, h: number, r: number): string {
  const k = Math.max(0, Math.min(r, w / 2, h / 2))
  return [
    `M${x + k},${y}`,
    `H${x + w - k}`,
    `Q${x + w},${y} ${x + w},${y + k}`,
    `V${y + h - k}`,
    `Q${x + w},${y + h} ${x + w - k},${y + h}`,
    `H${x + k}`,
    `Q${x},${y + h} ${x},${y + h - k}`,
    `V${y + k}`,
    `Q${x},${y} ${x + k},${y}`,
    'Z'
  ].join(' ')
}

let measureCtx: CanvasRenderingContext2D | null = null

/** Width of a line of text in the handwriting font. */
export function measureText(text: string, fontSize: number, font: string): number {
  measureCtx ??= document.createElement('canvas').getContext('2d')
  if (!measureCtx) return text.length * fontSize * 0.56
  measureCtx.font = `${fontSize}px ${font}`
  return measureCtx.measureText(text).width
}

/** Smooth a freehand stroke into an SVG path (quadratic curves through midpoints). */
export function smoothPath(points: { x: number; y: number }[]): string {
  if (!points.length) return ''
  if (points.length < 3) return `M${points[0].x},${points[0].y} ` + points.map((p) => `L${p.x},${p.y}`).join(' ')
  let d = `M${points[0].x},${points[0].y}`
  for (let i = 1; i < points.length - 1; i++) {
    const mx = (points[i].x + points[i + 1].x) / 2
    const my = (points[i].y + points[i + 1].y) / 2
    d += ` Q${points[i].x},${points[i].y} ${mx},${my}`
  }
  const last = points[points.length - 1]
  return d + ` L${last.x},${last.y}`
}
