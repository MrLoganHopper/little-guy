// Unit tests for the pure logic (no Electron needed). Run: npm test
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pointPose, travelMs } from '../src/shared/geometry.ts'
import { normalizePet, resolveAnimation } from '../src/shared/pet.ts'
import { DEFAULT_SETTINGS, deepMerge } from '../src/shared/settings.ts'
import { dipToPhysical, displayForDip, fromOverlayLocal, targetToDip, toOverlayLocal, type DisplayLike } from '../src/main/coords.ts'

const pet = { width: 100, height: 100 }
const pointer = { x: 0.9, y: 0.2 }
const area = { x: 0, y: 0, width: 1920, height: 1040 }

test('pointing: fingertip lands on the bottom-centre of the target', () => {
  const target = { x: 500, y: 300, width: 80, height: 30 }
  const pose = pointPose(target, pet, pointer, area)
  assert.equal(pose.facing, 1)
  assert.equal(pose.tipX, 540)
  assert.equal(pose.tipY, 330)
})

test('pointing: near the left edge the pet faces left', () => {
  const pose = pointPose({ x: 10, y: 300, width: 40, height: 20 }, pet, pointer, area)
  assert.equal(pose.facing, -1)
  assert.ok(pose.x >= 0)
  assert.equal(pose.tipX, 30)
})

test('pointing: stays on screen near the bottom (taskbar icons)', () => {
  const pose = pointPose({ x: 900, y: 1010, width: 40, height: 30 }, pet, pointer, area)
  assert.ok(pose.y + pet.height <= area.y + area.height)
  assert.ok(pose.x + pet.width <= area.width)
})

test('travel time is capped and never zero for real moves', () => {
  assert.equal(travelMs(0, 900, 1400), 0)
  assert.equal(travelMs(10, 900, 1400), 120)
  assert.equal(travelMs(100000, 900, 1400), 1400)
})

test('settings: user values override defaults, nested values survive', () => {
  const merged = deepMerge(DEFAULT_SETTINGS, { theme: { accent: '#00ff00' }, behavior: { wander: false } })
  assert.equal(merged.theme.accent, '#00ff00')
  assert.equal(merged.theme.bubbleBackground, DEFAULT_SETTINGS.theme.bubbleBackground)
  assert.equal(merged.behavior.wander, false)
  assert.equal(merged.behavior.walkSpeed, DEFAULT_SETTINGS.behavior.walkSpeed)
  assert.equal(DEFAULT_SETTINGS.theme.accent !== '#00ff00', true, 'defaults are not mutated')
})

test('pet: frames, sheets, images and fallbacks normalize', () => {
  const p = normalizePet(
    'demo',
    {
      size: { width: 64, height: 64 },
      animations: {
        idle: { frames: ['a.png', { file: 'b.png', ms: 50 }], fps: 4 },
        walk: { sheet: { file: 'walk.png', frameWidth: 32, frameHeight: 32, count: 6 }, fps: 12 },
        happy: { image: 'yay.gif', loop: false, then: 'idle' }
      }
    },
    (f) => `lg://pets/demo/${f}`,
    2
  )
  assert.equal(p.width, 128)
  const idle = p.animations.idle
  assert.equal(idle.kind, 'frames')
  if (idle.kind === 'frames') assert.deepEqual(idle.frames.map((f) => f.ms), [250, 50])
  assert.equal(p.animations.walk.kind, 'sheet')
  assert.equal(resolveAnimation(p, 'fly'), 'walk')
  assert.equal(resolveAnimation(p, 'wave'), 'happy')
  assert.equal(resolveAnimation(p, 'sleep'), 'idle')
  assert.equal(resolveAnimation(p, 'nonsense'), 'idle')
})

test('pet: missing idle is an error', () => {
  assert.throws(() => normalizePet('x', { animations: { walk: { image: 'w.png' } } }, (f) => f))
})

const displays: DisplayLike[] = [
  { id: 1, bounds: { x: 0, y: 0, width: 1280, height: 720 }, workArea: { x: 0, y: 0, width: 1280, height: 680 }, scaleFactor: 1.5 },
  { id: 2, bounds: { x: 1280, y: 0, width: 1920, height: 1080 }, workArea: { x: 1280, y: 0, width: 1920, height: 1040 }, scaleFactor: 1 }
]

test('coords: windows uses screenToDipRect', () => {
  const dip = targetToDip(
    { units: 'physical_px', bounds: { x: 300, y: 150, width: 30, height: 30 }, label: 'x', source: 'debug' },
    { platform: 'win32', screenToDipRect: (r) => ({ x: r.x / 1.5, y: r.y / 1.5, width: r.width / 1.5, height: r.height / 1.5 }), displays, primaryId: 1 }
  )
  assert.deepEqual(dip, { x: 200, y: 100, width: 20, height: 20 })
})

test('coords: dip passes through, and local coords subtract the display origin', () => {
  const dip = targetToDip(
    { units: 'dip', bounds: { x: 1400, y: 50, width: 10, height: 10 }, label: 'x', source: 'debug' },
    { platform: 'win32', displays, primaryId: 1 }
  )
  const d = displayForDip(dip, displays)
  assert.equal(d.id, 2)
  assert.deepEqual(toOverlayLocal(dip, d), { x: 120, y: 50, width: 10, height: 10 })
})

test('coords: circled areas go back to physical pixels on the right monitor', () => {
  const displays: DisplayLike[] = [
    { id: 1, bounds: { x: 0, y: 0, width: 1280, height: 720 }, workArea: { x: 0, y: 0, width: 1280, height: 680 }, scaleFactor: 1.5 },
    { id: 2, bounds: { x: 1280, y: 0, width: 1920, height: 1080 }, workArea: { x: 1280, y: 0, width: 1920, height: 1040 }, scaleFactor: 1 }
  ]
  const deps = { platform: 'linux', displays, primaryId: 1 }
  const local = { x: 100, y: 100, width: 50, height: 20 }
  assert.deepEqual(dipToPhysical(fromOverlayLocal(local, displays[0]), deps), { x: 150, y: 150, width: 75, height: 30 })
  assert.deepEqual(dipToPhysical(fromOverlayLocal(local, displays[1]), deps), { x: 1380, y: 100, width: 50, height: 20 })
  let called = false
  const win = { ...deps, platform: 'win32', dipToScreenRect: (r: typeof local) => ((called = true), r) }
  dipToPhysical(local, win)
  assert.ok(called, 'windows uses dipToScreenRect')
})

// ----- V3 voice ----------------------------------------------------------------------
test('settings: voice defaults merge with a partial override', () => {
  const s = deepMerge(DEFAULT_SETTINGS, { voice: { holdMs: 500, hint: { enabled: false } } })
  assert.equal(s.voice.holdMs, 500)
  assert.equal(s.voice.key, 'L')
  assert.equal(s.voice.hint.enabled, false)
  assert.equal(s.voice.hint.firstAfterMs, 60000)
  assert.equal(s.voice.recognition.engine, 'auto')
})

test('pet: a pet without the hint animation falls back to wave', () => {
  const p = normalizePet('t', { animations: { idle: { image: 'i.png' }, wave: { image: 'w.png' } } }, (f) => f)
  assert.equal(resolveAnimation(p, 'hint'), 'wave')
  const q = normalizePet('t', { animations: { idle: { image: 'i.png' } } }, (f) => f)
  assert.equal(resolveAnimation(q, 'hint'), 'idle')
})
