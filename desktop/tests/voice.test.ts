// Push-to-talk session reducer (shared/voice.ts). Mirrors STATE_MACHINE.md section 1.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { errorKind, initialVoiceState, reduce, voiceParams, type VoiceEffect, type VoiceInput, type VoiceState } from '../src/shared/voice.ts'

const P = voiceParams(30)
const types = (effects: VoiceEffect[]) => effects.map((e) => e.type)
const find = <T extends VoiceEffect['type']>(effects: VoiceEffect[], type: T) =>
  effects.find((e) => e.type === type) as Extract<VoiceEffect, { type: T }> | undefined

function run(inputs: VoiceInput[], start: VoiceState = initialVoiceState(true)) {
  let state = start
  const all: VoiceEffect[][] = []
  for (const i of inputs) {
    const step = reduce(state, i, P)
    state = step.state
    all.push(step.effects)
  }
  return { state, all, last: all[all.length - 1] }
}

const down = (now = 1000, typing = false): VoiceInput => ({ type: 'KEY_DOWN', now, typing, displayId: 7, preflight: 'ok' })

test('voice params: warn 5 s before the cap, cap clamped to 5..60 s', () => {
  assert.equal(P.maxMs, 30000)
  assert.equal(P.warnMs, 25000)
  assert.equal(voiceParams(600).maxMs, 60000)
  assert.equal(voiceParams(1).maxMs, 5000)
})

test('off ignores everything until voice becomes available', () => {
  const off = initialVoiceState(false)
  assert.equal(reduce(off, down(), P).state.phase, 'off')
  assert.equal(reduce(off, { type: 'AVAILABILITY', available: true }, P).state.phase, 'idle')
})

test('key down opens the panel, starts listening and arms the timers', () => {
  const { state, last } = run([down()])
  assert.equal(state.phase, 'opening')
  assert.equal(state.sid, 1)
  assert.equal(state.displayId, 7)
  assert.deepEqual(types(last), ['openPanel', 'startListen', 'startTimer', 'startTimer', 'startTimer'])
})

test('a failed pre-flight shows the error and opens nothing', () => {
  for (const preflight of ['micDenied', 'voiceOff', 'agentDown'] as const) {
    const step = reduce(initialVoiceState(true), { type: 'KEY_DOWN', now: 1, typing: false, displayId: 1, preflight }, P)
    assert.equal(step.state.phase, 'idle')
    assert.deepEqual(step.effects, [{ type: 'showError', kind: preflight }])
  }
})

test('happy path: started, partials, release, result -> submit and discovered', () => {
  const { state, all } = run([
    down(1000),
    { type: 'AGENT_STARTED', streaming: true },
    { type: 'AGENT_PARTIAL', stable: '', tail: 'where is' },
    { type: 'AGENT_PARTIAL', stable: 'where is', tail: ' the sort' },
    { type: 'KEY_UP', now: 3000 },
    { type: 'AGENT_RESULT', transcript: 'where is the sort button', reason: 'ok' }
  ])
  assert.equal(state.phase, 'idle')
  assert.deepEqual(all[1], [{ type: 'micLive', streaming: true }])
  assert.deepEqual(all[3], [{ type: 'text', stable: 'where is', tail: ' the sort', final: false }])
  assert.deepEqual(types(all[4]), ['stopListen', 'heading', 'startTimer', 'startTimer'])
  const end = all[5]
  assert.deepEqual(find(end, 'text'), { type: 'text', stable: 'where is the sort button', tail: '', final: true })
  assert.deepEqual(find(end, 'closePanel'), { type: 'closePanel', outcome: 'submit' })
  assert.deepEqual(find(end, 'submit'), { type: 'submit', text: 'where is the sort button' })
  assert.ok(find(end, 'markDiscovered'))
  assert.equal(end[0].type, 'clearTimers')
})

test('misfire: a quick release with no words cancels silently', () => {
  const { state, last } = run([down(1000), { type: 'KEY_UP', now: 1200 }])
  assert.equal(state.phase, 'idle')
  assert.deepEqual(types(last), ['clearTimers', 'cancelListen', 'closePanel'])
  assert.equal(find(last, 'closePanel')?.outcome, 'misfire')
})

test('misfire in a text field types the l the user probably meant', () => {
  const { last } = run([down(1000, true), { type: 'KEY_UP', now: 1100 }])
  assert.ok(find(last, 'injectL'))
})

test('a quick release that already has words is not a misfire', () => {
  const { state } = run([down(1000), { type: 'AGENT_PARTIAL', stable: '', tail: 'hi' }, { type: 'KEY_UP', now: 1100 }])
  assert.equal(state.phase, 'finalizing')
})

test('Esc while listening: never mind, then close after a beat', () => {
  const { state, last } = run([down(), { type: 'AGENT_STARTED', streaming: true }, { type: 'KEY_CANCEL', reason: 'escape' }])
  assert.equal(state.phase, 'idle')
  assert.ok(find(last, 'cancelListen'))
  assert.deepEqual(find(last, 'heading'), { type: 'heading', key: 'cancelled' })
  assert.deepEqual(find(last, 'closePanel'), { type: 'closePanel', outcome: 'cancel', delayMs: P.cancelShowMs })
  assert.equal(find(last, 'submit'), undefined)
})

test('Ctrl+Shift+X (STOP) cancels in every active phase', () => {
  for (const pre of [[down()], [down(), { type: 'AGENT_STARTED', streaming: true } as VoiceInput], [down(), { type: 'KEY_UP', now: 5000 } as VoiceInput]]) {
    const { state, last } = run([...pre, { type: 'STOP' }])
    assert.equal(state.phase, 'idle')
    assert.ok(find(last, 'cancelListen'))
  }
})

test('mic never comes up: micMissing after the timeout', () => {
  const { state, last } = run([down(), { type: 'TIMER', name: 'micReady' }])
  assert.equal(state.phase, 'idle')
  assert.ok(find(last, 'cancelListen'))
  assert.deepEqual(find(last, 'showError'), { type: 'showError', kind: 'micMissing' })
})

test('micReady timer after the mic is live does nothing', () => {
  const { state, last } = run([down(), { type: 'AGENT_STARTED', streaming: true }, { type: 'TIMER', name: 'micReady' }])
  assert.equal(state.phase, 'listening')
  assert.deepEqual(last, [])
})

test('agent errors map to the right bubble', () => {
  assert.equal(errorKind('mic_denied'), 'micDenied')
  assert.equal(errorKind('mic_busy'), 'micMissing')
  assert.equal(errorKind('mic_not_found'), 'micMissing')
  assert.equal(errorKind('stt_unavailable'), 'voiceOff')
  assert.equal(errorKind('agent_unavailable'), 'agentDown')
  assert.equal(errorKind('agent_exited'), 'sttFailed')
  const { last } = run([down(), { type: 'AGENT_ERROR', reason: 'mic_denied' }])
  assert.deepEqual(find(last, 'showError'), { type: 'showError', kind: 'micDenied' })
  assert.deepEqual(find(last, 'closePanel'), { type: 'closePanel', outcome: 'error' })
})

test('no speech: didntHear and nothing submitted', () => {
  const { last } = run([down(), { type: 'AGENT_STARTED', streaming: true }, { type: 'KEY_UP', now: 4000 }, { type: 'AGENT_RESULT', transcript: '', reason: 'no_speech' }])
  assert.deepEqual(find(last, 'showError'), { type: 'showError', kind: 'didntHear' })
  assert.equal(find(last, 'submit'), undefined)
  assert.equal(find(last, 'markDiscovered'), undefined)
})

test('warn timer changes the heading; max timer finalizes without a release', () => {
  let r = run([down(), { type: 'AGENT_STARTED', streaming: true }, { type: 'TIMER', name: 'warn' }])
  assert.deepEqual(r.last, [{ type: 'heading', key: 'wrappingUp' }])
  r = run([down(), { type: 'AGENT_STARTED', streaming: true }, { type: 'TIMER', name: 'max' }])
  assert.equal(r.state.phase, 'finalizing')
  assert.ok(find(r.last, 'stopListen'))
  r = run([down(), { type: 'AGENT_STARTED', streaming: true }, { type: 'TIMER', name: 'max' }, { type: 'KEY_UP', now: 99999 }])
  assert.equal(r.state.phase, 'finalizing')
  assert.deepEqual(r.last, [])
})

test('slow final: the panel collapses after panelWait, the bubble shows what he heard', () => {
  const { state, last } = run([
    down(),
    { type: 'AGENT_PARTIAL', stable: 'open the', tail: ' view menu' },
    { type: 'KEY_UP', now: 5000 },
    { type: 'TIMER', name: 'panelWait' }
  ])
  assert.equal(state.panelOpen, false)
  assert.deepEqual(last, [{ type: 'closePanel', outcome: 'submit' }, { type: 'pendingStatus', text: 'open the view menu' }])
  // The final arrives after the panel closed: submit without touching the panel.
  const end = reduce(state, { type: 'AGENT_RESULT', transcript: 'open the view menu', reason: 'ok' }, P)
  assert.equal(find(end.effects, 'closePanel'), undefined)
  assert.deepEqual(find(end.effects, 'submit'), { type: 'submit', text: 'open the view menu' })
})

test('no final in time: submit the last partial, or fail when there is none', () => {
  let r = run([down(), { type: 'AGENT_PARTIAL', stable: 'undo', tail: ' that' }, { type: 'KEY_UP', now: 5000 }, { type: 'TIMER', name: 'final' }])
  assert.ok(find(r.last, 'cancelListen'))
  assert.deepEqual(find(r.last, 'submit'), { type: 'submit', text: 'undo that' })
  r = run([down(), { type: 'AGENT_STARTED', streaming: false }, { type: 'KEY_UP', now: 5000 }, { type: 'TIMER', name: 'final' }])
  assert.deepEqual(find(r.last, 'showError'), { type: 'showError', kind: 'sttFailed' })
})

test('engine failure after release offers the partial text', () => {
  const { last } = run([down(), { type: 'AGENT_PARTIAL', stable: '', tail: 'where is sort' }, { type: 'KEY_UP', now: 5000 }, { type: 'AGENT_ERROR', reason: 'stt_failed' }])
  assert.deepEqual(find(last, 'showError'), { type: 'showError', kind: 'sttFailed', partial: 'where is sort' })
})

test('a second key down while finalizing is ignored; stale events in idle are ignored', () => {
  const fin = run([down(), { type: 'KEY_UP', now: 5000 }]).state
  assert.deepEqual(reduce(fin, down(6000), P).effects, [])
  const idle = initialVoiceState(true)
  for (const e of [{ type: 'AGENT_PARTIAL', stable: 'x', tail: '' }, { type: 'AGENT_RESULT', transcript: 'x', reason: 'ok' }, { type: 'TIMER', name: 'final' }] as VoiceInput[]) {
    assert.deepEqual(reduce(idle, e, P), { state: idle, effects: [] })
  }
})

test('losing availability mid-session cancels and turns voice off', () => {
  const { state, last } = run([down(), { type: 'AGENT_STARTED', streaming: true }, { type: 'AVAILABILITY', available: false }])
  assert.equal(state.phase, 'off')
  assert.ok(find(last, 'cancelListen'))
})

test('transcripts are trimmed, whitespace collapsed and capped at 2000 chars', () => {
  const long = 'a '.repeat(1500)
  const { last } = run([down(), { type: 'AGENT_STARTED', streaming: true }, { type: 'KEY_UP', now: 9000 }, { type: 'AGENT_RESULT', transcript: `  ${long}  `, reason: 'ok' }])
  const text = find(last, 'submit')?.text ?? ''
  assert.ok(text.length <= 2000 && !text.startsWith(' ') && !text.includes('  '))
})

test('each session gets a new sid', () => {
  const a = run([down(), { type: 'KEY_CANCEL', reason: 'escape' }])
  const b = reduce(a.state, down(9000), P)
  assert.equal(b.state.sid, 2)
})

// ----- hands-free: woken by name (WAKE_WORD.md) ------------------------------
const wake = (bare = false, preflight: 'ok' | 'micDenied' | 'voiceOff' | 'agentDown' = 'ok'): VoiceInput => ({
  type: 'WAKE',
  now: 1000,
  displayId: 3,
  preflight,
  bare,
  follow: false
})

test('hearing his name opens the panel hands-free; "Yes?" when only the name was said', () => {
  const step = reduce(initialVoiceState(true), wake(false), P)
  assert.equal(step.state.phase, 'opening')
  assert.equal(step.state.handsFree, true)
  assert.deepEqual(find(step.effects, 'openPanel'), { type: 'openPanel', displayId: 3, heading: 'listening' })
  assert.deepEqual(find(step.effects, 'startListen'), { type: 'startListen', handsFree: true })
  assert.equal(find(reduce(initialVoiceState(true), wake(true), P).effects, 'openPanel')?.heading, 'wakeAck')
})

test('holding L still opens a push-to-talk session', () => {
  const step = reduce(initialVoiceState(true), down(), P)
  assert.equal(step.state.handsFree, false)
  assert.deepEqual(find(step.effects, 'startListen'), { type: 'startListen', handsFree: false })
  assert.equal(find(step.effects, 'openPanel')?.heading, 'listening')
})

test('a wake that cannot listen stays quiet (no error bubble out of nowhere)', () => {
  for (const pf of ['micDenied', 'voiceOff', 'agentDown'] as const) {
    const step = reduce(initialVoiceState(true), wake(false, pf), P)
    assert.equal(step.state.phase, 'idle')
    assert.deepEqual(step.effects, [])
  }
})

test('hands-free: the agent ends the session on a pause and the question is sent', () => {
  const { state, last } = run([
    wake(),
    { type: 'AGENT_STARTED', streaming: true },
    { type: 'KEY_UP', now: 1200 }, // a stray release from earlier: ignored, no key started this
    { type: 'AGENT_PARTIAL', stable: 'where is', tail: ' it' },
    { type: 'AGENT_RESULT', transcript: 'Where is the export button?', reason: 'ok' }
  ])
  assert.equal(state.phase, 'idle')
  assert.equal(state.handsFree, false)
  assert.deepEqual(find(last, 'submit'), { type: 'submit', text: 'Where is the export button?' })
})

test('hands-free: nothing said after the name, or "never mind", closes quietly', () => {
  for (const transcript of ['', 'Never mind.', 'nothing', 'Not you']) {
    const { state, last } = run([wake(true), { type: 'AGENT_STARTED', streaming: true }, { type: 'AGENT_RESULT', transcript, reason: 'no_speech' }])
    assert.equal(state.phase, 'idle')
    assert.ok(!types(last).includes('submit') && !types(last).includes('showError'), transcript)
    assert.equal(find(last, 'closePanel')?.outcome, 'cancel')
  }
})

test('push-to-talk: "never mind" cancels instead of asking it', () => {
  const { last } = run([down(), { type: 'AGENT_STARTED', streaming: true }, { type: 'KEY_UP', now: 3000 }, { type: 'AGENT_RESULT', transcript: 'never mind', reason: 'ok' }])
  assert.ok(!types(last).includes('submit'))
  assert.ok(types(last).includes('cancelListen'))
})

test('Esc (KEY_CANCEL) cancels a hands-free session; a wake while busy is ignored', () => {
  const { state, last } = run([wake(), { type: 'AGENT_STARTED', streaming: true }, { type: 'KEY_CANCEL', reason: 'escape' }])
  assert.equal(state.phase, 'idle')
  assert.ok(types(last).includes('cancelListen'))
  const busy = run([down(), wake()])
  assert.equal(busy.state.handsFree, false)
  assert.deepEqual(busy.last, [])
})
