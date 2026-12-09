// Drawing model, mark geometry and whiteboard layout. Run: npm test
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  arrowGeom,
  borderPoint,
  captionSpot,
  ellipseAround,
  layoutBoard,
  mapRects,
  normalizeDrawing,
  rankNodes,
  shapeBorder,
  placeBoard,
  wrapText,
  type Beat
} from '../src/shared/drawing.ts'

const area = { x: 0, y: 0, width: 1920, height: 1040 }

test('ellipse encloses every corner of the control', () => {
  for (const r of [
    { x: 100, y: 100, width: 40, height: 40 },
    { x: 100, y: 100, width: 220, height: 30 },
    { x: 100, y: 100, width: 600, height: 22 },
    { x: 100, y: 100, width: 4, height: 4 }
  ]) {
    const e = ellipseAround(r)
    const hw = r.width / 2
    const hh = r.height / 2
    assert.ok((hw / e.rx) ** 2 + (hh / e.ry) ** 2 <= 1.0001, JSON.stringify({ r, e }))
    assert.ok(e.rx >= 14 && e.ry >= 14)
  }
})

test('borderPoint lands on the rect edge', () => {
  const r = { x: 0, y: 0, width: 100, height: 50 }
  assert.deepEqual(borderPoint(r, { x: 500, y: 25 }), { x: 100, y: 25 })
  assert.deepEqual(borderPoint(r, { x: 50, y: -300 }), { x: 50, y: 0 })
})

test('arrow without a start comes from open space and stops short of the control', () => {
  const target = { x: 1700, y: 60, width: 60, height: 30 } // top-right corner
  const g = arrowGeom(target, null, area)
  assert.ok(g.x1 < g.x2, 'tail is to the left')
  assert.ok(g.y1 > g.y2, 'tail is below')
  assert.ok(g.x2 < target.x + target.width + 12 && g.x2 < target.x + 1, 'tip outside the control')
  assert.ok(g.x1 >= 24 && g.y1 <= area.height - 24)
})

test('arrow between two controls runs edge to edge', () => {
  const a = { x: 100, y: 100, width: 50, height: 20 }
  const b = { x: 400, y: 100, width: 50, height: 20 }
  const g = arrowGeom(b, a, area)
  assert.ok(g.x1 > 150 && g.x1 < 165)
  assert.ok(g.x2 < 400 && g.x2 > 385)
  assert.equal(g.y1, 110)
})

test('captions stay on screen', () => {
  const spot = captionSpot({ width: 200, height: 30 }, area, { rect: { x: 1880, y: 1020, width: 30, height: 15 } })
  assert.ok(spot.x + 200 <= area.width && spot.y + 30 <= area.height && spot.x >= 0 && spot.y >= 0)
  const beside = captionSpot({ width: 100, height: 20 }, area, { rect: { x: 100, y: 100, width: 50, height: 20 } })
  assert.ok(beside.x > 150, 'prefers the right side')
})

test('normalizeDrawing drops junk and keeps good marks', () => {
  const d = normalizeDrawing({
    mode: 'screen',
    title: 'Sorting',
    units: 'physical_px',
    beats: [
      { say: 'This is Sort.', marks: [{ kind: 'circle', rect: { x: 1, y: 2, width: 3, height: 4 } }, { kind: 'laser', rect: { x: 0, y: 0, width: 1, height: 1 } }, { kind: 'box' }] },
      { say: '', marks: [] },
      'nonsense'
    ]
  })
  assert.ok(d)
  assert.equal(d.beats.length, 1)
  assert.equal(d.beats[0].marks!.length, 1)
  assert.equal(d.beats[0].marks![0].id, 'm1')
  assert.equal(normalizeDrawing({ mode: 'paint', beats: [] }), null)
  assert.equal(normalizeDrawing({ mode: 'board', beats: [{ say: '' }] }), null)
})

test('mapRects converts marks and arrow starts', () => {
  const d = normalizeDrawing({
    mode: 'screen',
    title: '',
    beats: [{ say: 'x', marks: [{ kind: 'arrow', rect: { x: 10, y: 10, width: 10, height: 10 }, from: { x: 0, y: 0, width: 2, height: 2 } }] }]
  })!
  const half = mapRects(d, (r) => ({ x: r.x / 2, y: r.y / 2, width: r.width / 2, height: r.height / 2 }))
  assert.deepEqual(half.beats[0].marks![0].rect, { x: 5, y: 5, width: 5, height: 5 })
  assert.deepEqual(half.beats[0].marks![0].from, { x: 0, y: 0, width: 1, height: 1 })
})

test('wrapText wraps and cuts long words', () => {
  assert.deepEqual(wrapText('the quick brown fox jumps', 10), ['the quick', 'brown fox', 'jumps'])
  assert.deepEqual(wrapText('supercalifragilistic', 8), ['supercal', 'ifragili', 'stic'])
  assert.deepEqual(wrapText('', 8), [''])
})

test('ranking follows edges and survives loops', () => {
  const r = rankNodes(['a', 'b', 'c', 'd'], [
    { from: 'a', to: 'b' },
    { from: 'b', to: 'c' },
    { from: 'c', to: 'a' }, // loop back
    { from: 'a', to: 'c' }
  ])
  assert.equal(r.get('a'), 0)
  assert.equal(r.get('b'), 1)
  assert.equal(r.get('c'), 2)
  assert.equal(r.get('d'), 0)
})

const flow: Beat[] = [
  { say: 'You write code.', nodes: [{ id: 'code', text: 'Your code' }] },
  { say: 'Git saves snapshots.', nodes: [{ id: 'commit', text: 'Commit', shape: 'ellipse' }], edges: [{ from: 'code', to: 'commit', label: 'git commit' }] },
  { say: 'Push sends them.', nodes: [{ id: 'remote', text: 'GitHub', shape: 'diamond' }], edges: [{ from: 'commit', to: 'remote' }, { from: 'ghost', to: 'remote' }] }
]

function overlaps(a: { x: number; y: number; width: number; height: number }, b: typeof a): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
}

test('flow-right puts each step to the right, with no overlaps', () => {
  const r = layoutBoard(flow, 'flow-right')
  const [code, commit, remote] = r.nodes
  assert.ok(code.x < commit.x && commit.x < remote.x)
  assert.equal(r.edges.length, 2, 'edge to a missing node is dropped')
  assert.equal(r.nodes[1].beat, 1)
  assert.equal(r.edges[1].beat, 2)
  for (const n of r.nodes) assert.ok(n.x + n.width <= r.width && n.y + n.height <= r.height)
  for (let i = 0; i < r.nodes.length; i++) for (let j = i + 1; j < r.nodes.length; j++) assert.ok(!overlaps(r.nodes[i], r.nodes[j]))
})

test('flow-down stacks steps vertically', () => {
  const r = layoutBoard(flow, 'flow-down')
  assert.ok(r.nodes[0].y < r.nodes[1].y && r.nodes[1].y < r.nodes[2].y)
})

test('grid and free layouts place every node without overlap', () => {
  const many: Beat[] = [{ say: 'all', nodes: Array.from({ length: 7 }, (_, i) => ({ id: `n${i}`, text: `Node ${i}` })) }]
  const grid = layoutBoard(many, 'grid')
  for (let i = 0; i < 7; i++) for (let j = i + 1; j < 7; j++) assert.ok(!overlaps(grid.nodes[i], grid.nodes[j]))
  const free = layoutBoard([{ say: '', nodes: [{ id: 'a', text: 'A', x: 0.1, y: 0.1 }, { id: 'b', text: 'B', x: 0.9, y: 0.9 }] }], 'free')
  assert.ok(free.nodes[1].x > free.nodes[0].x + 300)
  // Missing coordinates fall back to a grid instead of piling up at 0,0.
  const partial = layoutBoard([{ say: '', nodes: [{ id: 'a', text: 'A', x: 0.5, y: 0.5 }, { id: 'b', text: 'B' }] }], 'free')
  assert.ok(!overlaps(partial.nodes[0], partial.nodes[1]))
})

test('edges start and end on the shape outlines', () => {
  const r = layoutBoard(flow, 'flow-right')
  const commit = r.nodes[1]
  const e = r.edges[0] // code -> commit, commit is an ellipse
  const cx = commit.x + commit.width / 2
  const cy = commit.y + commit.height / 2
  const v = ((e.x2 - cx) / (commit.width / 2)) ** 2 + ((e.y2 - cy) / (commit.height / 2)) ** 2
  assert.ok(v > 1 && v < 1.3, `edge ends just outside the ellipse (${v})`)
  const d = shapeBorder({ x: 0, y: 0, width: 100, height: 60, shape: 'diamond' }, { x: 500, y: 30 })
  assert.deepEqual(d, { x: 100, y: 30 })
})

test('whiteboard card sits beside the pet and clear of his bubble', () => {
  const screen = { x: 0, y: 0, width: 1440, height: 920 }
  const pet = { x: 1330, y: 820, width: 100, height: 100 }
  const p = placeBoard({ width: 600, height: 140 }, pet, screen, 600, 400)
  const cardRight = p.x + 600 * p.scale + 24
  assert.ok(cardRight <= pet.x + pet.width - 400, `card ends before the bubble starts (${cardRight})`)
  assert.ok(p.y >= 0 && p.x >= 0)
  // Pet on the left: card goes to the right of the bubble.
  const q = placeBoard({ width: 600, height: 140 }, { ...pet, x: 10 }, screen, 600, 400)
  assert.ok(q.x >= 10 + 400)
  // Tiny screen: shrinks to fit and goes above.
  const small = placeBoard({ width: 1200, height: 300 }, { x: 300, y: 500, width: 100, height: 100 }, { x: 0, y: 0, width: 700, height: 600 }, 600, 400)
  assert.ok(small.scale < 1 && small.y + 300 * small.scale < 500)
})

test('labelled edges get enough room between steps', () => {
  const r = layoutBoard(flow, 'flow-right')
  const [code, commit] = r.nodes
  assert.ok(commit.x - (code.x + code.width) >= 'git commit'.length * 15 * 0.56 + 28)
})

test('labels beside vertical edges fit on the board', () => {
  const r = layoutBoard([{ say: '', nodes: [{ id: 'a', text: 'A' }, { id: 'b', text: 'B' }], edges: [{ from: 'a', to: 'b', label: 'a very long edge label' }] }], 'flow-down')
  const e = r.edges[0]
  assert.ok((e.x1 + e.x2) / 2 + 'a very long edge label'.length * 15 * 0.56 + 6 <= r.width)
})
