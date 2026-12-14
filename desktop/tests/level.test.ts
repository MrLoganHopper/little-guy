// Waveform envelope (shared/level.ts).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Envelope, normalize } from '../src/shared/level.ts'

const run = (env: Envelope, db: number, ms: number) => {
  let v = 0
  for (let t = 0; t < ms; t += 16) {
    if (t % 32 === 0) env.push(db)
    v = env.step(16)
  }
  return v
}

test('silence stays near zero', () => {
  assert.ok(run(new Envelope(), -90, 2000) < 0.02)
})

test('speech near -12 dBFS fills the meter', () => {
  assert.ok(run(new Envelope(), -12, 400) > 0.95)
})

test('attack is fast and release is slow', () => {
  const env = new Envelope()
  run(env, -90, 1000)
  env.push(-12)
  const afterAttack = env.step(50)
  assert.ok(afterAttack > 0.8, `attack ${afterAttack}`)
  run(env, -12, 300)
  env.silence()
  const after100 = env.step(100)
  assert.ok(after100 > 0.5 && after100 < 0.7, `release ${after100}`)
})

test('noise floor adapts to a noisy room and stays clamped', () => {
  const env = new Envelope()
  run(env, -42, 2500)
  assert.equal(env.floor, -42)
  const quiet = new Envelope()
  run(quiet, -100, 2500)
  assert.equal(quiet.floor, -70)
  const loud = new Envelope()
  run(loud, -20, 2500)
  assert.equal(loud.floor, -40)
})

test('normalize: clamps and curves', () => {
  assert.equal(normalize(-80, -55, -12), 0)
  assert.equal(normalize(0, -55, -12), 1)
  assert.equal(normalize(Number.NaN, -55, -12), 0)
  assert.ok(normalize(-33.5, -55, -12) > 0.5) // the 0.6 curve lifts soft voices
})
