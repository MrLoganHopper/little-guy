// Drawings: Little Guy's marks on your screen and his whiteboard diagrams.
//
// A drawing is a list of BEATS. Each beat is one thing he says plus what he
// draws while saying it, so narration and ink stay in sync. Two modes:
//
//   screen  marks on real controls (circle, arrow, highlight...). Python finds
//           each control and sends its rectangle; main converts it to overlay
//           pixels; the renderer draws it with rough.js.
//   board   a whiteboard card with boxes and arrows. The AI only names nodes
//           and edges; layoutBoard() below decides where everything goes.
//
// Everything in this file is pure (no DOM, no Electron) and unit tested.

import { clamp, type Rect } from './geometry.ts'

export type MarkKind = 'circle' | 'box' | 'underline' | 'highlight' | 'arrow' | 'label' | 'check' | 'cross' | 'number'
export const MARK_KINDS: MarkKind[] = ['circle', 'box', 'underline', 'highlight', 'arrow', 'label', 'check', 'cross', 'number']

export type Ink = 'accent' | 'red' | 'blue' | 'green' | 'yellow'
export const INKS: Ink[] = ['accent', 'red', 'blue', 'green', 'yellow']

export interface ScreenMark {
  id: string
  kind: MarkKind
  /** The thing being marked. Physical px from Python, overlay-local DIP after main converts it. */
  rect: Rect
  /** Arrows only: where the arrow starts. Without it the arrow comes in from open space. */
  from?: Rect
  /** Caption (label, arrow tail text) or the digit for "number". */
  text?: string
  color?: Ink
}

export type NodeShape = 'box' | 'ellipse' | 'diamond' | 'note'
export const NODE_SHAPES: NodeShape[] = ['box', 'ellipse', 'diamond', 'note']

export interface BoardNode {
  id: string
  text: string
  shape?: NodeShape
  color?: Ink
  /** Only for layout "free": centre as a 0..1 fraction of the board. */
  x?: number
  y?: number
}

export interface BoardEdge {
  from: string
  to: string
  label?: string
  color?: Ink
}

export type BoardLayout = 'flow-right' | 'flow-down' | 'grid' | 'free'
export const BOARD_LAYOUTS: BoardLayout[] = ['flow-right', 'flow-down', 'grid', 'free']

export interface Beat {
  say: string
  marks?: ScreenMark[]
  nodes?: BoardNode[]
  edges?: BoardEdge[]
}

export interface Drawing {
  mode: 'screen' | 'board'
  title: string
  layout?: BoardLayout
  units?: 'physical_px' | 'dip'
  beats: Beat[]
}

export interface Pt {
  x: number
  y: number
}

// ---------------------------------------------------------------------------
// Validation (the renderer must never crash on a bad drawing)
// ---------------------------------------------------------------------------

export const LIMITS = { beats: 8, marksPerBeat: 6, nodes: 16, edges: 24, text: 60, say: 400, title: 80 }

function str(v: unknown, max: number): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : ''
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

export function asRect(v: unknown): Rect | null {
  if (!v || typeof v !== 'object') return null
  const r = v as Record<string, unknown>
  const x = num(r.x)
  const y = num(r.y)
  const width = num(r.width)
  const height = num(r.height)
  if (x === null || y === null || width === null || height === null || width < 0 || height < 0) return null
  return { x, y, width, height }
}

function ink(v: unknown): Ink | undefined {
  return INKS.includes(v as Ink) ? (v as Ink) : undefined
}

/** Coerce untrusted JSON into a Drawing, dropping anything malformed. Null if nothing is left. */
export function normalizeDrawing(raw: unknown): Drawing | null {
  if (!raw || typeof raw !== 'object') return null
  const d = raw as Record<string, unknown>
  const mode = d.mode === 'board' ? 'board' : d.mode === 'screen' ? 'screen' : null
  if (!mode || !Array.isArray(d.beats)) return null
  const beats: Beat[] = []
  let markId = 0
  for (const b of d.beats.slice(0, LIMITS.beats)) {
    if (!b || typeof b !== 'object') continue
    const beat = b as Record<string, unknown>
    const out: Beat = { say: str(beat.say, LIMITS.say) }
    if (mode === 'screen') {
      out.marks = []
      for (const m of Array.isArray(beat.marks) ? beat.marks.slice(0, LIMITS.marksPerBeat) : []) {
        const mark = m as Record<string, unknown>
        const rect = asRect(mark?.rect)
        if (!rect || !MARK_KINDS.includes(mark.kind as MarkKind)) continue
        const from = asRect(mark.from)
        out.marks.push({
          id: str(mark.id, 40) || `m${++markId}`,
          kind: mark.kind as MarkKind,
          rect,
          ...(from ? { from } : {}),
          ...(str(mark.text, LIMITS.text) ? { text: str(mark.text, LIMITS.text) } : {}),
          ...(ink(mark.color) ? { color: ink(mark.color) } : {})
        })
      }
    } else {
      out.nodes = []
      for (const n of Array.isArray(beat.nodes) ? beat.nodes : []) {
        const node = n as Record<string, unknown>
        const id = str(node?.id, 40)
        if (!id) continue
        const x = num(node.x)
        const y = num(node.y)
        out.nodes.push({
          id,
          text: str(node.text, LIMITS.text) || id,
          ...(NODE_SHAPES.includes(node.shape as NodeShape) ? { shape: node.shape as NodeShape } : {}),
          ...(ink(node.color) ? { color: ink(node.color) } : {}),
          ...(x !== null && y !== null ? { x: clamp(x, 0, 1), y: clamp(y, 0, 1) } : {})
        })
      }
      out.edges = []
      for (const e of Array.isArray(beat.edges) ? beat.edges : []) {
        const edge = e as Record<string, unknown>
        const from = str(edge?.from, 40)
        const to = str(edge?.to, 40)
        if (!from || !to) continue
        out.edges.push({
          from,
          to,
          ...(str(edge.label, LIMITS.text) ? { label: str(edge.label, LIMITS.text) } : {}),
          ...(ink(edge.color) ? { color: ink(edge.color) } : {})
        })
      }
    }
    const hasInk = (out.marks?.length ?? 0) + (out.nodes?.length ?? 0) + (out.edges?.length ?? 0) > 0
    if (out.say || hasInk) beats.push(out)
  }
  if (!beats.length) return null
  const layout = BOARD_LAYOUTS.includes(d.layout as BoardLayout) ? (d.layout as BoardLayout) : 'flow-right'
  return {
    mode,
    title: str(d.title, LIMITS.title),
    beats,
    ...(mode === 'board' ? { layout } : {}),
    ...(d.units === 'physical_px' || d.units === 'dip' ? { units: d.units } : {})
  }
}

/** Every rect in a screen drawing, mapped (used by main to convert units). */
export function mapRects(drawing: Drawing, fn: (r: Rect) => Rect): Drawing {
  return {
    ...drawing,
    beats: drawing.beats.map((b) => ({
      ...b,
      marks: b.marks?.map((m) => ({ ...m, rect: fn(m.rect), ...(m.from ? { from: fn(m.from) } : {}) }))
    }))
  }
}

/** The first mark's rectangle: decides which monitor the drawing goes on. */
export function firstRect(drawing: Drawing): Rect | null {
  for (const b of drawing.beats) for (const m of b.marks ?? []) return m.rect
  return null
}

// ---------------------------------------------------------------------------
// Screen-mark geometry
// ---------------------------------------------------------------------------

export function center(r: Rect): Pt {
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
}

export function inflate(r: Rect, pad: number): Rect {
  return { x: r.x - pad, y: r.y - pad, width: r.width + 2 * pad, height: r.height + 2 * pad }
}

export function union(rects: Rect[]): Rect | null {
  if (!rects.length) return null
  const x1 = Math.min(...rects.map((r) => r.x))
  const y1 = Math.min(...rects.map((r) => r.y))
  const x2 = Math.max(...rects.map((r) => r.x + r.width))
  const y2 = Math.max(...rects.map((r) => r.y + r.height))
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 }
}

export function boundsOfPoints(points: Pt[]): Rect | null {
  if (!points.length) return null
  const xs = points.map((p) => p.x)
  const ys = points.map((p) => p.y)
  const x = Math.min(...xs)
  const y = Math.min(...ys)
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y }
}

/** An ellipse that goes around a rectangle with a little air, corners included. */
export function ellipseAround(r: Rect, pad = 8, minRadius = 14): { cx: number; cy: number; rx: number; ry: number } {
  const c = center(r)
  const m = 0.3 * Math.min(r.width, r.height)
  const hw = r.width / 2
  const hh = r.height / 2
  const rx = Math.max(hw + pad + m, minRadius)
  let ry = Math.max(hh + pad + m, minRadius)
  // Make sure the rectangle's corners are inside: (hw/rx)^2 + (hh/ry)^2 <= 1
  const inside = 1 - (hw / rx) ** 2
  if ((hh / ry) ** 2 > inside) ry = hh / Math.sqrt(Math.max(inside, 0.05)) + pad / 2
  return { cx: c.x, cy: c.y, rx, ry }
}

/** Where a ray from the rect's centre toward `toward` leaves the rect. */
export function borderPoint(r: Rect, toward: Pt): Pt {
  const c = center(r)
  const dx = toward.x - c.x
  const dy = toward.y - c.y
  if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return c
  const tx = dx === 0 ? Infinity : r.width / 2 / Math.abs(dx)
  const ty = dy === 0 ? Infinity : r.height / 2 / Math.abs(dy)
  const t = Math.min(tx, ty)
  return { x: c.x + dx * t, y: c.y + dy * t }
}

function unit(dx: number, dy: number): Pt {
  const len = Math.hypot(dx, dy) || 1
  return { x: dx / len, y: dy / len }
}

export interface ArrowGeom {
  x1: number
  y1: number
  x2: number
  y2: number
  /** Unit vector from the target back toward the tail (where a caption goes). */
  dir: Pt
}

/**
 * An arrow ending just outside `to`. With `from`, it runs between the two
 * rects. Without, it comes in diagonally from whichever side has more room.
 */
export function arrowGeom(to: Rect, from: Rect | null | undefined, area: Rect, length = 120, gap = 8): ArrowGeom {
  if (from) {
    const a = center(from)
    const b = center(to)
    const dir = unit(a.x - b.x, a.y - b.y)
    const start = borderPoint(from, b)
    const end = borderPoint(to, a)
    return { x1: start.x - dir.x * gap, y1: start.y - dir.y * gap, x2: end.x + dir.x * gap, y2: end.y + dir.y * gap, dir }
  }
  const c = center(to)
  const ac = center(area)
  // Come from the side with more room, always on a diagonal so it reads as "pointing".
  const sx = c.x > ac.x ? -1 : 1
  const sy = c.y > ac.y ? -1 : 1
  const dir = unit(sx, sy * 0.75)
  const end = borderPoint(inflate(to, gap), { x: c.x + dir.x * 1000, y: c.y + dir.y * 1000 })
  const margin = 24
  const x1 = clamp(end.x + dir.x * length, area.x + margin, area.x + area.width - margin)
  const y1 = clamp(end.y + dir.y * length, area.y + margin, area.y + area.height - margin)
  return { x1, y1, x2: end.x, y2: end.y, dir }
}

/** Two short strokes forming an arrowhead at (x2, y2). */
export function arrowHead(g: ArrowGeom, size = 16, spread = 0.5): [Pt, Pt] {
  const back = unit(g.x1 - g.x2, g.y1 - g.y2)
  const rot = (v: Pt, a: number): Pt => ({ x: v.x * Math.cos(a) - v.y * Math.sin(a), y: v.x * Math.sin(a) + v.y * Math.cos(a) })
  const l = rot(back, spread)
  const r = rot(back, -spread)
  return [
    { x: g.x2 + l.x * size, y: g.y2 + l.y * size },
    { x: g.x2 + r.x * size, y: g.y2 + r.y * size }
  ]
}

/**
 * Top-left for a caption box of `size` near `anchor`, pushed out along `dir`
 * (or beside `rect` when no direction is given), kept inside `area`.
 */
export function captionSpot(
  size: { width: number; height: number },
  area: Rect,
  opts: { anchor: Pt; dir: Pt } | { rect: Rect }
): Pt {
  const gap = 8
  let x: number
  let y: number
  if ('rect' in opts) {
    const r = opts.rect
    const roomRight = area.x + area.width - (r.x + r.width)
    const roomLeft = r.x - area.x
    if (roomRight >= size.width + gap * 2) {
      x = r.x + r.width + gap * 2
      y = r.y + r.height / 2 - size.height / 2
    } else if (roomLeft >= size.width + gap * 2) {
      x = r.x - gap * 2 - size.width
      y = r.y + r.height / 2 - size.height / 2
    } else {
      x = r.x + r.width / 2 - size.width / 2
      y = r.y + r.height + gap
      if (y + size.height > area.y + area.height) y = r.y - gap - size.height
    }
  } else {
    const { anchor, dir } = opts
    // Put the box on the far side of the anchor in the arrow's direction.
    x = anchor.x + (dir.x >= 0 ? gap : -gap - size.width)
    y = anchor.y + (dir.y >= 0 ? gap / 2 : -gap / 2 - size.height)
    if (Math.abs(dir.x) < 0.3) x = anchor.x - size.width / 2
  }
  return {
    x: clamp(x, area.x + 4, area.x + area.width - size.width - 4),
    y: clamp(y, area.y + 4, area.y + area.height - size.height - 4)
  }
}

// ---------------------------------------------------------------------------
// Whiteboard layout
// ---------------------------------------------------------------------------

export interface PlacedNode {
  id: string
  text: string
  lines: string[]
  shape: NodeShape
  color?: Ink
  /** Top-left and size in board pixels. */
  x: number
  y: number
  width: number
  height: number
  /** First beat it appears in. */
  beat: number
}

export interface PlacedEdge {
  from: string
  to: string
  label?: string
  color?: Ink
  x1: number
  y1: number
  x2: number
  y2: number
  beat: number
}

export interface BoardResult {
  nodes: PlacedNode[]
  edges: PlacedEdge[]
  width: number
  height: number
}

export interface BoardOptions {
  fontSize: number
  lineHeight: number
  maxChars: number
  gapX: number
  gapY: number
  margin: number
  /** For layout "free": the canvas the 0..1 fractions refer to. */
  freeWidth: number
  freeHeight: number
}

export const BOARD_DEFAULTS: BoardOptions = {
  fontSize: 17,
  lineHeight: 22,
  maxChars: 18,
  gapX: 64,
  gapY: 34,
  margin: 28,
  freeWidth: 640,
  freeHeight: 420
}

/** Greedy word wrap. Words longer than the limit are cut. */
export function wrapText(text: string, maxChars: number): string[] {
  const words = text.split(/\s+/).filter(Boolean)
  const lines: string[] = []
  let line = ''
  for (let word of words) {
    while (word.length > maxChars) {
      if (line) {
        lines.push(line)
        line = ''
      }
      lines.push(word.slice(0, maxChars))
      word = word.slice(maxChars)
    }
    if (!word) continue
    if (!line) line = word
    else if (line.length + 1 + word.length <= maxChars) line += ' ' + word
    else {
      lines.push(line)
      line = word
    }
  }
  if (line) lines.push(line)
  return lines.length ? lines : ['']
}

function nodeSize(lines: string[], shape: NodeShape, o: BoardOptions): { width: number; height: number } {
  const longest = Math.max(...lines.map((l) => l.length))
  const textW = longest * o.fontSize * 0.56
  const textH = lines.length * o.lineHeight
  let width = Math.max(textW + 32, 96)
  let height = Math.max(textH + 22, 48)
  if (shape === 'ellipse') {
    width *= 1.25
    height *= 1.3
  } else if (shape === 'diamond') {
    width *= 1.5
    height *= 1.7
  }
  return { width: Math.round(width), height: Math.round(height) }
}

/** Point where the line from the node's centre toward `toward` crosses its outline. */
export function shapeBorder(n: { x: number; y: number; width: number; height: number; shape: NodeShape }, toward: Pt): Pt {
  const c = { x: n.x + n.width / 2, y: n.y + n.height / 2 }
  const dx = toward.x - c.x
  const dy = toward.y - c.y
  if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return c
  const hw = n.width / 2
  const hh = n.height / 2
  let t: number
  if (n.shape === 'ellipse') t = 1 / Math.sqrt((dx / hw) ** 2 + (dy / hh) ** 2)
  else if (n.shape === 'diamond') t = 1 / (Math.abs(dx) / hw + Math.abs(dy) / hh)
  else t = Math.min(dx === 0 ? Infinity : hw / Math.abs(dx), dy === 0 ? Infinity : hh / Math.abs(dy))
  return { x: c.x + dx * t, y: c.y + dy * t }
}

/**
 * Rank nodes for flow layouts: each node sits one step after its furthest
 * predecessor. Edges that would make a loop are ignored for ranking.
 */
export function rankNodes(ids: string[], edges: { from: string; to: string }[]): Map<string, number> {
  const out = new Map<string, string[]>(ids.map((id) => [id, []]))
  for (const e of edges) if (out.has(e.from) && out.has(e.to) && e.from !== e.to) out.get(e.from)!.push(e.to)

  // Drop back edges with a DFS in declaration order.
  const state = new Map<string, 0 | 1 | 2>()
  const forward = new Map<string, string[]>(ids.map((id) => [id, []]))
  const visit = (u: string): void => {
    state.set(u, 1)
    for (const v of out.get(u)!) {
      const s = state.get(v) ?? 0
      if (s === 1) continue // back edge: would make a cycle
      forward.get(u)!.push(v)
      if (s === 0) visit(v)
    }
    state.set(u, 2)
  }
  for (const id of ids) if (!state.get(id)) visit(id)

  // Longest path over the remaining DAG (Kahn's order).
  const indeg = new Map<string, number>(ids.map((id) => [id, 0]))
  for (const vs of forward.values()) for (const v of vs) indeg.set(v, indeg.get(v)! + 1)
  const rank = new Map<string, number>(ids.map((id) => [id, 0]))
  const queue = ids.filter((id) => indeg.get(id) === 0)
  while (queue.length) {
    const u = queue.shift()!
    for (const v of forward.get(u)!) {
      rank.set(v, Math.max(rank.get(v)!, rank.get(u)! + 1))
      indeg.set(v, indeg.get(v)! - 1)
      if (indeg.get(v) === 0) queue.push(v)
    }
  }
  return rank
}

/** Lay out every node and edge from all beats at once, so nothing jumps as beats reveal. */
export function layoutBoard(beats: Beat[], layout: BoardLayout = 'flow-right', options: Partial<BoardOptions> = {}): BoardResult {
  const o = { ...BOARD_DEFAULTS, ...options }
  const nodes: PlacedNode[] = []
  const byId = new Map<string, PlacedNode>()
  const rawEdges: (BoardEdge & { beat: number })[] = []
  beats.forEach((b, beat) => {
    for (const n of b.nodes ?? []) {
      if (byId.has(n.id) || nodes.length >= LIMITS.nodes) continue
      const shape = n.shape ?? 'box'
      const lines = wrapText(n.text, o.maxChars)
      const placed: PlacedNode = { id: n.id, text: n.text, lines, shape, color: n.color, x: 0, y: 0, ...nodeSize(lines, shape, o), beat }
      nodes.push(placed)
      byId.set(n.id, placed)
    }
    for (const e of b.edges ?? []) rawEdges.push({ ...e, beat })
  })
  const edges = rawEdges.filter((e) => byId.has(e.from) && byId.has(e.to) && e.from !== e.to).slice(0, LIMITS.edges)
  if (!nodes.length) return { nodes: [], edges: [], width: 0, height: 0 }

  const useFree = layout === 'free' && beats.every((b) => (b.nodes ?? []).every((n) => n.x !== undefined && n.y !== undefined))
  if (useFree) {
    const src = new Map(beats.flatMap((b) => b.nodes ?? []).map((n) => [n.id, n]))
    for (const n of nodes) {
      const s = src.get(n.id)!
      n.x = s.x! * o.freeWidth - n.width / 2
      n.y = s.y! * o.freeHeight - n.height / 2
    }
  } else if (layout === 'grid' || (layout === 'free' && !useFree)) {
    const cols = Math.ceil(Math.sqrt(nodes.length))
    const cellW = Math.max(...nodes.map((n) => n.width)) + o.gapX * 0.6
    const cellH = Math.max(...nodes.map((n) => n.height)) + o.gapY
    nodes.forEach((n, i) => {
      n.x = (i % cols) * cellW + (cellW - n.width) / 2
      n.y = Math.floor(i / cols) * cellH + (cellH - n.height) / 2
    })
  } else {
    const rank = rankNodes(
      nodes.map((n) => n.id),
      edges
    )
    const ranks: PlacedNode[][] = []
    for (const n of nodes) (ranks[rank.get(n.id)!] ??= []).push(n)
    // One barycentre pass: order each rank by the average slot of its parents.
    const slot = new Map<string, number>()
    ranks.forEach((list, r) => {
      if (r > 0) {
        const score = (n: PlacedNode): number => {
          const parents = edges.filter((e) => e.to === n.id && slot.has(e.from)).map((e) => slot.get(e.from)!)
          return parents.length ? parents.reduce((a, b) => a + b, 0) / parents.length : Infinity
        }
        list.sort((a, b) => score(a) - score(b))
      }
      list.forEach((n, i) => slot.set(n.id, i))
    })
    const across = layout === 'flow-down'
    // Leave room between ranks for the longest edge label.
    const labelW = Math.max(0, ...edges.map((e) => (e.label ? e.label.length * 15 * 0.56 + 28 : 0)))
    const rankGap = across ? o.gapY * 1.6 : Math.max(o.gapX, labelW + 24)
    // (flow-down puts labels beside the arrow, so they need width, not height)
    // Main axis: one band per rank. Cross axis: nodes stacked and centred.
    const bandSize = ranks.map((list) => Math.max(...list.map((n) => (across ? n.height : n.width))))
    const crossTotal = ranks.map((list) => list.reduce((s, n) => s + (across ? n.width : n.height), 0) + (list.length - 1) * (across ? o.gapX * 0.5 : o.gapY))
    const crossMax = Math.max(...crossTotal)
    let main = 0
    ranks.forEach((list, r) => {
      let cross = (crossMax - crossTotal[r]) / 2
      for (const n of list) {
        if (across) {
          n.y = main + (bandSize[r] - n.height) / 2
          n.x = cross
          cross += n.width + o.gapX * 0.5
        } else {
          n.x = main + (bandSize[r] - n.width) / 2
          n.y = cross
          cross += n.height + o.gapY
        }
      }
      main += bandSize[r] + rankGap
    })
  }

  // Normalize so the drawing starts at the margin.
  const minX = Math.min(...nodes.map((n) => n.x))
  const minY = Math.min(...nodes.map((n) => n.y))
  for (const n of nodes) {
    n.x = Math.round(n.x - minX + o.margin)
    n.y = Math.round(n.y - minY + o.margin)
  }
  const width = Math.max(...nodes.map((n) => n.x + n.width)) + o.margin
  const height = Math.max(...nodes.map((n) => n.y + n.height)) + o.margin

  const placedEdges: PlacedEdge[] = edges.map((e) => {
    const a = byId.get(e.from)!
    const b = byId.get(e.to)!
    const ca = { x: a.x + a.width / 2, y: a.y + a.height / 2 }
    const cb = { x: b.x + b.width / 2, y: b.y + b.height / 2 }
    const p1 = shapeBorder(a, cb)
    const p2 = shapeBorder(b, ca)
    const d = unit(p2.x - p1.x, p2.y - p1.y)
    const gap = 5
    return {
      from: e.from,
      to: e.to,
      label: e.label,
      color: e.color,
      x1: p1.x + d.x * gap,
      y1: p1.y + d.y * gap,
      x2: p2.x - d.x * gap,
      y2: p2.y - d.y * gap,
      // An edge shows once both ends exist.
      beat: Math.max(e.beat, a.beat, b.beat)
    }
  })
  // Labels on vertical edges sit to the right of the line: make sure they fit.
  let fullWidth = width
  for (const e of placedEdges) {
    if (e.label && Math.abs(e.y2 - e.y1) > Math.abs(e.x2 - e.x1)) {
      fullWidth = Math.max(fullWidth, (e.x1 + e.x2) / 2 + e.label.length * 15 * 0.56 + 30)
    }
  }
  return { nodes, edges: placedEdges, width: Math.round(fullWidth), height: Math.round(height) }
}

// ---------------------------------------------------------------------------
// Whiteboard card placement
// ---------------------------------------------------------------------------

export interface BoardPlacement {
  x: number
  y: number
  /** Board pixels -> screen pixels. */
  scale: number
}

export const BOARD_CHROME = { title: 34, pad: 12 }

/**
 * Where the card goes: beside the pet and his speech bubble (which can be
 * `bubbleWidth` wide), on whichever side has more room. If neither side
 * fits, it goes above them.
 */
export function placeBoard(
  layout: { width: number; height: number },
  pet: { x: number; y: number; width: number; height: number },
  area: { x: number; y: number; width: number; height: number },
  boardWidth: number,
  bubbleWidth = 400
): BoardPlacement {
  const gap = 16
  const maxW = Math.min(boardWidth, area.width - 32)
  const maxH = area.height * 0.7
  const scale = Math.min(1, maxW / Math.max(layout.width, 1), (maxH - BOARD_CHROME.title) / Math.max(layout.height, 1))
  const w = layout.width * scale + BOARD_CHROME.pad * 2
  const h = layout.height * scale + BOARD_CHROME.title + BOARD_CHROME.pad
  // The strip the pet and his bubble use (same alignment rules as the bubble).
  const cx = pet.x + pet.width / 2
  let b1 = cx - bubbleWidth / 2
  let b2 = cx + bubbleWidth / 2
  if (b1 < area.x + 8) [b1, b2] = [pet.x, pet.x + bubbleWidth]
  else if (b2 > area.x + area.width - 8) [b1, b2] = [pet.x + pet.width - bubbleWidth, pet.x + pet.width]
  const left = Math.min(b1, pet.x)
  const right = Math.max(b2, pet.x + pet.width)
  const roomLeft = left - area.x
  const roomRight = area.x + area.width - right
  let x: number
  let y = pet.y + pet.height - h
  if (Math.max(roomLeft, roomRight) >= w + gap * 1.5) {
    x = roomLeft >= roomRight ? left - gap - w : right + gap
  } else {
    // No room beside: stack it above the bubble.
    x = cx - w / 2
    y = pet.y - 200 - h
  }
  x = Math.max(area.x + 8, Math.min(x, area.x + area.width - w - 8))
  y = Math.max(area.y + 8, Math.min(y, area.y + area.height - h - 8))
  return { x, y, scale }
}
