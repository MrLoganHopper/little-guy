// Builds the strokes and captions for one drawing, beat by beat.
// Screen marks and whiteboard diagrams both become the same two things:
//   Stroke   hand-drawn paths traced in like a pen
//   Caption  handwritten text that fades in once its stroke is mostly drawn

import {
  arrowGeom,
  arrowHead,
  captionSpot,
  ellipseAround,
  inflate,
  layoutBoard,
  type BoardResult,
  type Drawing,
  type ScreenMark
} from '@shared/drawing'
import type { Rect } from '@shared/geometry'
import type { Settings } from '@shared/settings'
import { baseOptions, inkColor, measureText, shapes, textColor, type InkPath } from './ink'

export interface Stroke {
  key: string
  beat: number
  paths: InkPath[]
  /** ms after the beat starts. */
  delay: number
  duration: number
  /** Highlighter: a translucent block that wipes in left to right. */
  wipe?: Rect & { color: string }
}

export interface Caption {
  key: string
  beat: number
  /** Top-left of the text block. */
  x: number
  y: number
  width: number
  height: number
  lines: string[]
  color: string
  fontSize: number
  delay: number
  align: 'start' | 'middle'
  /** Paint a soft card behind the text (edge labels, screen captions). */
  backdrop?: boolean
  bold?: boolean
}

export interface BuiltInk {
  strokes: Stroke[]
  captions: Caption[]
  /** How long each beat's drawing takes, ms. */
  beatInkMs: number[]
}

const STAGGER = 180

function caption(
  key: string,
  beat: number,
  text: string,
  fontSize: number,
  font: string,
  color: string,
  delay: number,
  place: (size: { width: number; height: number }) => { x: number; y: number }
): Caption {
  const width = measureText(text, fontSize, font) + 12
  const height = fontSize * 1.4
  const at = place({ width, height })
  return { key, beat, x: at.x, y: at.y, width, height, lines: [text], color, fontSize, delay, align: 'start', backdrop: true }
}

/** Screen marks for every beat, in overlay pixels. */
export function buildScreen(drawing: Drawing, s: Settings, area: Rect): BuiltInk {
  const strokes: Stroke[] = []
  const captions: Caption[] = []
  const beatInkMs: number[] = []
  const font = s.draw.font
  const fontSize = 20
  const ms = s.draw.strokeMs

  drawing.beats.forEach((beat, b) => {
    const marks = beat.marks ?? []
    marks.forEach((m: ScreenMark, i) => {
      const delay = i * STAGGER
      const color = inkColor(s, m.color, s.draw.colors.accent)
      const tColor = textColor(s, m.color, s.draw.colors.accent)
      const o = baseOptions(s, m.id, color)
      const r = m.rect
      const add = (paths: InkPath[], duration = ms, extra: Partial<Stroke> = {}) =>
        strokes.push({ key: `${m.id}-${strokes.length}`, beat: b, paths, delay, duration, ...extra })
      const textAt = delay + ms * 0.6
      switch (m.kind) {
        case 'circle': {
          const e = ellipseAround(r, 8)
          add(shapes.ellipse(e.cx, e.cy, e.rx * 2, e.ry * 2, o))
          break
        }
        case 'box': {
          const p = inflate(r, 6)
          add(shapes.rect(p.x, p.y, p.width, p.height, o))
          break
        }
        case 'underline': {
          const y = r.y + r.height + 4
          add(shapes.curve([[r.x - 2, y + 1], [r.x + r.width / 2, y - 1], [r.x + r.width + 2, y + 2]], { ...o, roughness: o.roughness! * 0.6 }))
          break
        }
        case 'highlight': {
          const p = inflate(r, 3)
          add([], ms, { wipe: { ...p, color: inkColor(s, m.color ?? 'yellow', s.draw.colors.yellow) } })
          break
        }
        case 'arrow': {
          const g = arrowGeom(r, m.from, area)
          const [h1, h2] = arrowHead(g, 18)
          add(shapes.line(g.x1, g.y1, g.x2, g.y2, o), ms)
          strokes.push({
            key: `${m.id}-head`,
            beat: b,
            paths: shapes.open([[h1.x, h1.y], [g.x2, g.y2], [h2.x, h2.y]], { ...o, roughness: o.roughness! * 0.5 }),
            delay: delay + ms * 0.85,
            duration: ms * 0.35
          })
          if (m.text) {
            captions.push(caption(`${m.id}-t`, b, m.text, fontSize, font, tColor, textAt, (size) =>
              captionSpot(size, area, { anchor: { x: g.x1, y: g.y1 }, dir: g.dir })))
          }
          break
        }
        case 'label':
          captions.push(caption(`${m.id}-t`, b, m.text || '?', fontSize, font, tColor, delay, (size) => captionSpot(size, area, { rect: r })))
          break
        case 'check': {
          const x = r.x + r.width + 10
          const y = r.y + r.height / 2
          add(shapes.open([[x, y], [x + 9, y + 11], [x + 30, y - 16]], { ...o, strokeWidth: o.strokeWidth! + 1 }), ms * 0.6)
          break
        }
        case 'cross': {
          const p = inflate(r, 4)
          add(shapes.line(p.x, p.y, p.x + p.width, p.y + p.height, o), ms * 0.5)
          strokes.push({
            key: `${m.id}-x2`,
            beat: b,
            paths: shapes.line(p.x + p.width, p.y, p.x, p.y + p.height, o),
            delay: delay + ms * 0.5,
            duration: ms * 0.5
          })
          break
        }
        case 'number': {
          const radius = 14
          // Sits just outside the top-left corner, clear of any circle around the control.
          const cx = Math.max(area.x + radius + 2, r.x - 12)
          const cy = Math.max(area.y + radius + 2, r.y - 12)
          add(shapes.ellipse(cx, cy, radius * 2, radius * 2, { ...o, fill: color, fillStyle: 'solid', roughness: 0.8 }), ms * 0.6)
          captions.push({
            key: `${m.id}-n`,
            beat: b,
            x: cx - radius,
            y: cy - radius * 0.72,
            width: radius * 2,
            height: radius * 1.4,
            lines: [(m.text || '1').slice(0, 2)],
            color: '#FFFFFF',
            fontSize: 17,
            delay: delay + ms * 0.4,
            align: 'middle',
            bold: true
          })
          break
        }
      }
    })
    beatInkMs[b] = marks.length ? (marks.length - 1) * STAGGER + ms : 0
  })
  return { strokes, captions, beatInkMs }
}

export interface BuiltBoard extends BuiltInk {
  layout: BoardResult
}

/** Whiteboard nodes and edges, in board pixels (the card scales them). */
export function buildBoard(drawing: Drawing, s: Settings, fit?: { width: number; height: number }): BuiltBoard {
  let layout = layoutBoard(drawing.beats, drawing.layout ?? 'flow-right')
  // A long chain drawn left-to-right gets shrunk until it's unreadable; if turning
  // it on its side keeps the text much bigger, do that instead.
  if (fit && (drawing.layout === 'flow-right' || drawing.layout === 'flow-down' || !drawing.layout)) {
    const other = layoutBoard(drawing.beats, drawing.layout === 'flow-down' ? 'flow-right' : 'flow-down')
    const scale = (l: BoardResult) => Math.min(1, fit.width / Math.max(l.width, 1), fit.height / Math.max(l.height, 1))
    if (scale(other) >= scale(layout) * 1.3) layout = other
  }
  const strokes: Stroke[] = []
  const captions: Caption[] = []
  const beatInkMs: number[] = drawing.beats.map(() => 0)
  const marker = s.theme.bubbleText
  const font = s.draw.font
  const ms = s.draw.strokeMs
  const order = new Map<number, number>() // items drawn so far in each beat
  const nextDelay = (beat: number) => {
    const n = order.get(beat) ?? 0
    order.set(beat, n + 1)
    beatInkMs[beat] = Math.max(beatInkMs[beat] ?? 0, n * STAGGER + ms)
    return n * STAGGER
  }

  for (const n of layout.nodes) {
    const delay = nextDelay(n.beat)
    const color = inkColor(s, n.color, marker)
    const tint = n.shape === 'note' ? '#FFF3B0' : n.color ? `${inkColor(s, n.color, marker)}22` : undefined
    const o = baseOptions(s, n.id, color, tint ? { fill: tint, fillStyle: 'solid' } : {})
    const cx = n.x + n.width / 2
    const cy = n.y + n.height / 2
    let paths: InkPath[]
    if (n.shape === 'ellipse') paths = shapes.ellipse(cx, cy, n.width, n.height, o)
    else if (n.shape === 'diamond') paths = shapes.poly([[cx, n.y], [n.x + n.width, cy], [cx, n.y + n.height], [n.x, cy]], o)
    else paths = shapes.rect(n.x, n.y, n.width, n.height, o)
    strokes.push({ key: `n-${n.id}`, beat: n.beat, paths, delay, duration: ms })
    const lineH = 22
    captions.push({
      key: `nt-${n.id}`,
      beat: n.beat,
      x: n.x,
      y: cy - (n.lines.length * lineH) / 2,
      width: n.width,
      height: n.lines.length * lineH,
      lines: n.lines,
      color: textColor(s, n.color, marker),
      fontSize: 17,
      delay: delay + ms * 0.5,
      align: 'middle'
    })
  }

  for (const e of layout.edges) {
    const delay = nextDelay(e.beat)
    const color = inkColor(s, e.color, marker)
    const o = baseOptions(s, `${e.from}>${e.to}`, color, { strokeWidth: Math.max(2, s.draw.strokeWidth - 0.5) })
    const g = { x1: e.x1, y1: e.y1, x2: e.x2, y2: e.y2, dir: { x: 0, y: 0 } }
    const [h1, h2] = arrowHead(g, 13)
    strokes.push({ key: `e-${e.from}-${e.to}`, beat: e.beat, paths: shapes.line(e.x1, e.y1, e.x2, e.y2, o), delay, duration: ms * 0.8 })
    strokes.push({
      key: `eh-${e.from}-${e.to}`,
      beat: e.beat,
      paths: shapes.open([[h1.x, h1.y], [e.x2, e.y2], [h2.x, h2.y]], { ...o, roughness: 0.6 }),
      delay: delay + ms * 0.7,
      duration: ms * 0.3
    })
    if (e.label) {
      const fontSize = 15
      const width = measureText(e.label, fontSize, font) + 10
      // Beside the line, never on top of it: right of vertical edges, above horizontal ones.
      const mx = (e.x1 + e.x2) / 2
      const my = (e.y1 + e.y2) / 2
      const height = fontSize * 1.4
      const vertical = Math.abs(e.y2 - e.y1) > Math.abs(e.x2 - e.x1)
      captions.push({
        key: `el-${e.from}-${e.to}`,
        beat: e.beat,
        x: vertical ? mx + 6 : mx - width / 2,
        y: vertical ? my - height / 2 : my - height - 1,
        width,
        height,
        lines: [e.label],
        color: textColor(s, e.color, marker),
        fontSize,
        delay: delay + ms * 0.6,
        align: vertical ? 'start' : 'middle',
        backdrop: true
      })
    }
  }
  return { strokes, captions, beatInkMs, layout }
}
