// Voice onboarding hint schedule (shared/hint.ts) and state.json parsing.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { canShowHint, nextHintDelay } from '../src/shared/hint.ts'
import { parseState } from '../src/shared/stateFile.ts'
import { DEFAULT_SETTINGS } from '../src/shared/settings.ts'

const P = DEFAULT_SETTINGS.voice.hint
const C = { discovered: false, available: true, shownThisSession: 0, shownEver: 0 }

test('first hint after a minute, then 5, 15, 30, 30 minutes', () => {
  assert.equal(nextHintDelay(C, P), 60_000)
  const gaps = [1, 2, 3, 4].map((n) => nextHintDelay({ ...C, shownEver: n, shownThisSession: Math.min(n, 3) }, P))
  assert.deepEqual(gaps, [5 * 60_000, 15 * 60_000, 30 * 60_000, 30 * 60_000])
})

test('no hint once discovered, when voice is unavailable, disabled, or capped for the session', () => {
  assert.equal(nextHintDelay({ ...C, discovered: true }, P), null)
  assert.equal(nextHintDelay({ ...C, available: false }, P), null)
  assert.equal(nextHintDelay(C, { ...P, enabled: false }), null)
  assert.equal(nextHintDelay({ ...C, shownThisSession: 4, shownEver: 4 }, P), null)
})

test('the hint only plays while Little Guy is idle with nothing else going on', () => {
  const idle = { state: 'idle', busy: false, moving: false, bubbleOpen: false, dragging: false, voiceActive: false, grounded: true }
  assert.equal(canShowHint(idle), true)
  for (const change of [{ state: 'sleep' }, { busy: true }, { moving: true }, { bubbleOpen: true }, { dragging: true }, { voiceActive: true }, { grounded: false }]) {
    assert.equal(canShowHint({ ...idle, ...change }), false, JSON.stringify(change))
  }
})

test('state.json: forgiving parse with safe defaults', () => {
  assert.deepEqual(parseState('not json').voice, { discovered: false, hintsShown: 0, captionShown: false, wakeConsent: 'unasked' })
  const v = parseState(JSON.stringify({ version: 1, voice: { discovered: true, hintsShown: 3.7, captionShown: 'yes' } })).voice
  assert.equal(v.discovered, true)
  assert.equal(v.hintsShown, 3)
  assert.equal(v.captionShown, false)
  assert.equal(parseState(JSON.stringify({ voice: { hintsShown: -2 } })).voice.hintsShown, 0)
})

test('listen-for-my-name consent: only yes or no are kept, anything else means not asked yet', () => {
  assert.equal(parseState(JSON.stringify({ voice: { wakeConsent: 'yes' } })).voice.wakeConsent, 'yes')
  assert.equal(parseState(JSON.stringify({ voice: { wakeConsent: 'no' } })).voice.wakeConsent, 'no')
  assert.equal(parseState(JSON.stringify({ voice: { wakeConsent: true } })).voice.wakeConsent, 'unasked')
  assert.equal(parseState(JSON.stringify({ version: 1, voice: { discovered: true } })).voice.wakeConsent, 'unasked')
})
