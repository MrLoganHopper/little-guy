// The voice session as a pure state machine (unit tested, no Electron).
// Started by holding L (push-to-talk) or by saying his name (hands-free).
//
// main/voice.ts feeds it inputs (key helper events, agent events, timers)
// and carries out the effects it returns. The transitions are documented in
// specs/v3-voice-interaction/STATE_MACHINE.md section 1; keep them in sync.

export type VoicePhase = 'off' | 'idle' | 'opening' | 'listening' | 'finalizing'

export type VoiceErrorKind = 'didntHear' | 'micDenied' | 'micMissing' | 'sttFailed' | 'voiceOff' | 'agentDown'

export type HeadingKey = 'listening' | 'wrappingUp' | 'gotIt' | 'cancelled' | 'wakeAck'

export type TimerName = 'micReady' | 'warn' | 'max' | 'panelWait' | 'final'

export type CloseOutcome = 'submit' | 'cancel' | 'misfire' | 'error'

export type Preflight = 'ok' | 'micDenied' | 'voiceOff' | 'agentDown'

export interface VoiceParams {
  /** A release sooner than this after activation, with no words yet, is a misfire. */
  minUtteranceMs: number
  micReadyMs: number
  warnMs: number
  maxMs: number
  /** After release, keep the panel open at most this long waiting for the final text. */
  panelWaitMs: number
  /** After release, give up on the final text after this long. */
  finalMs: number
  /** How long "Okay, never mind." shows before the panel closes. */
  cancelShowMs: number
}

export function voiceParams(maxSeconds = 30): VoiceParams {
  const maxMs = Math.max(5, Math.min(60, maxSeconds)) * 1000
  return {
    minUtteranceMs: 300,
    micReadyMs: 2000,
    warnMs: Math.max(1000, maxMs - 5000),
    maxMs,
    panelWaitMs: 1200,
    finalMs: 3000,
    cancelShowMs: 600
  }
}

export interface VoiceState {
  phase: VoicePhase
  /** Session id: bumps on every new session so late events from an old one are ignored. */
  sid: number
  activatedAt: number
  typing: boolean
  displayId: number | null
  stable: string
  tail: string
  panelOpen: boolean
  /** Woken by name: no key to let go of; the agent ends the session when you pause. */
  handsFree: boolean
}

export function initialVoiceState(available = false): VoiceState {
  return {
    phase: available ? 'idle' : 'off',
    sid: 0,
    activatedAt: 0,
    typing: false,
    displayId: null,
    stable: '',
    tail: '',
    panelOpen: false,
    handsFree: false
  }
}

export type VoiceInput =
  | { type: 'KEY_DOWN'; now: number; typing: boolean; displayId: number; preflight: Preflight }
  /** He heard his name (or a follow-up right after an answer). `bare`: only the name was said. */
  | { type: 'WAKE'; now: number; displayId: number; preflight: Preflight; bare: boolean; follow: boolean }
  | { type: 'KEY_UP'; now: number }
  | { type: 'KEY_CANCEL'; reason: string }
  | { type: 'STOP' }
  | { type: 'AGENT_STARTED'; streaming: boolean }
  | { type: 'AGENT_PARTIAL'; stable: string; tail: string }
  | { type: 'AGENT_RESULT'; transcript: string; reason: string }
  | { type: 'AGENT_ERROR'; reason: string }
  | { type: 'TIMER'; name: TimerName }
  | { type: 'AVAILABILITY'; available: boolean }

export type VoiceEffect =
  | { type: 'openPanel'; displayId: number; heading: HeadingKey }
  | { type: 'startListen'; handsFree: boolean }
  | { type: 'stopListen' }
  | { type: 'cancelListen' }
  | { type: 'micLive'; streaming: boolean }
  | { type: 'text'; stable: string; tail: string; final: boolean }
  | { type: 'heading'; key: HeadingKey }
  | { type: 'closePanel'; outcome: CloseOutcome; delayMs?: number }
  | { type: 'pendingStatus'; text: string }
  | { type: 'clearBubble' }
  | { type: 'submit'; text: string }
  | { type: 'markDiscovered' }
  | { type: 'showError'; kind: VoiceErrorKind; partial?: string }
  | { type: 'injectL' }
  | { type: 'startTimer'; name: TimerName; ms: number }
  | { type: 'clearTimers' }

export interface Step {
  state: VoiceState
  effects: VoiceEffect[]
}

/** Agent error reasons (docs/PROTOCOL.md) to what Little Guy says. */
export function errorKind(reason: string): VoiceErrorKind {
  if (reason === 'mic_denied') return 'micDenied'
  if (reason === 'mic_not_found' || reason === 'mic_busy') return 'micMissing'
  if (reason === 'stt_unavailable') return 'voiceOff'
  if (reason === 'agent_unavailable' || reason === 'agent_starting') return 'agentDown'
  return 'sttFailed'
}

const MAX_CHARS = 2000 // the same cap as typed questions

/** Saying one of these instead of a question just closes the panel. */
const NEVER_MIND = /^(never ?mind|nevermind|cancel|stop|nothing|forget it|no(pe)?|nah|sorry|not you)[.!]*$/i

function heard(s: VoiceState): string {
  return `${s.stable}${s.tail}`.replace(/\s+/g, ' ').trim()
}

function toIdle(s: VoiceState): VoiceState {
  return { ...s, phase: 'idle', stable: '', tail: '', panelOpen: false, typing: false, handsFree: false }
}

/** Throw the session away: stop the agent, say "never mind" if the panel is up. */
function cancel(s: VoiceState, p: VoiceParams): Step {
  const effects: VoiceEffect[] = [{ type: 'clearTimers' }, { type: 'cancelListen' }]
  if (s.panelOpen) {
    effects.push({ type: 'heading', key: 'cancelled' }, { type: 'closePanel', outcome: 'cancel', delayMs: p.cancelShowMs })
  } else {
    effects.push({ type: 'clearBubble' })
  }
  return { state: toIdle(s), effects }
}

function fail(s: VoiceState, kind: VoiceErrorKind, alsoCancel: boolean): Step {
  const effects: VoiceEffect[] = [{ type: 'clearTimers' }]
  if (alsoCancel) effects.push({ type: 'cancelListen' })
  if (s.panelOpen) effects.push({ type: 'closePanel', outcome: 'error' })
  const partial = heard(s)
  effects.push(kind === 'sttFailed' && partial ? { type: 'showError', kind, partial } : { type: 'showError', kind })
  return { state: toIdle(s), effects }
}

function submit(s: VoiceState, text: string, alsoCancel: boolean): Step {
  const clean = text.replace(/\s+/g, ' ').trim().slice(0, MAX_CHARS)
  const effects: VoiceEffect[] = [{ type: 'clearTimers' }]
  if (alsoCancel) effects.push({ type: 'cancelListen' })
  if (s.panelOpen) {
    effects.push({ type: 'text', stable: clean, tail: '', final: true }, { type: 'closePanel', outcome: 'submit' })
  }
  effects.push({ type: 'submit', text: clean }, { type: 'markDiscovered' })
  return { state: toIdle(s), effects }
}

function release(s: VoiceState, p: VoiceParams): Step {
  return {
    state: { ...s, phase: 'finalizing' },
    effects: [
      { type: 'stopListen' },
      { type: 'heading', key: 'gotIt' },
      { type: 'startTimer', name: 'panelWait', ms: p.panelWaitMs },
      { type: 'startTimer', name: 'final', ms: p.finalMs }
    ]
  }
}

function result(s: VoiceState, transcript: string, p: VoiceParams): Step {
  const text = transcript.trim()
  if (s.handsFree && (!text || NEVER_MIND.test(text))) {
    // Woken by name but nothing (or "never mind") followed: close quietly, no scolding.
    const effects: VoiceEffect[] = [{ type: 'clearTimers' }]
    if (s.panelOpen) effects.push({ type: 'heading', key: 'cancelled' }, { type: 'closePanel', outcome: 'cancel', delayMs: p.cancelShowMs })
    return { state: toIdle(s), effects }
  }
  if (!text) return fail(s, 'didntHear', false)
  if (NEVER_MIND.test(text)) return cancel(s, p)
  return submit(s, text, false)
}

function open(s: VoiceState, p: VoiceParams, now: number, displayId: number, typing: boolean, handsFree: boolean, heading: HeadingKey): Step {
  const next: VoiceState = {
    ...s,
    phase: 'opening',
    sid: s.sid + 1,
    activatedAt: now,
    typing,
    displayId,
    stable: '',
    tail: '',
    panelOpen: true,
    handsFree
  }
  return {
    state: next,
    effects: [
      { type: 'openPanel', displayId, heading },
      { type: 'startListen', handsFree },
      { type: 'startTimer', name: 'micReady', ms: p.micReadyMs },
      { type: 'startTimer', name: 'warn', ms: p.warnMs },
      { type: 'startTimer', name: 'max', ms: p.maxMs }
    ]
  }
}

export function reduce(s: VoiceState, e: VoiceInput, p: VoiceParams): Step {
  const same = (state: VoiceState): Step => ({ state, effects: [] })

  if (e.type === 'AVAILABILITY') {
    if (!e.available) {
      if (s.phase === 'opening' || s.phase === 'listening' || s.phase === 'finalizing') {
        const step = cancel(s, p)
        return { state: { ...step.state, phase: 'off' }, effects: step.effects }
      }
      return same({ ...s, phase: 'off' })
    }
    return same(s.phase === 'off' ? { ...s, phase: 'idle' } : s)
  }

  switch (s.phase) {
    case 'off':
      return same(s)

    case 'idle': {
      if (e.type === 'WAKE') {
        // Hands-free can't explain a problem to someone who may not be looking: stay quiet.
        if (e.preflight !== 'ok') return same(s)
        return open(s, p, e.now, e.displayId, false, true, e.bare ? 'wakeAck' : 'listening')
      }
      if (e.type !== 'KEY_DOWN') return same(s)
      if (e.preflight !== 'ok') return { state: s, effects: [{ type: 'showError', kind: e.preflight }] }
      return open(s, p, e.now, e.displayId, e.typing, false, 'listening')
    }

    case 'opening':
    case 'listening': {
      switch (e.type) {
        case 'AGENT_STARTED':
          if (s.phase === 'listening') return same(s)
          return { state: { ...s, phase: 'listening' }, effects: [{ type: 'micLive', streaming: e.streaming }] }
        case 'AGENT_PARTIAL': {
          const next: VoiceState = { ...s, phase: 'listening', stable: e.stable, tail: e.tail }
          const effects: VoiceEffect[] = s.phase === 'opening' ? [{ type: 'micLive', streaming: true }] : []
          effects.push({ type: 'text', stable: e.stable, tail: e.tail, final: false })
          return { state: next, effects }
        }
        case 'KEY_UP': {
          if (s.handsFree) return same(s) // no key started this session
          if (e.now - s.activatedAt < p.minUtteranceMs && !heard(s)) {
            const effects: VoiceEffect[] = [
              { type: 'clearTimers' },
              { type: 'cancelListen' },
              { type: 'closePanel', outcome: 'misfire' }
            ]
            if (s.typing) effects.push({ type: 'injectL' })
            return { state: toIdle(s), effects }
          }
          return release(s, p)
        }
        case 'KEY_CANCEL':
        case 'STOP':
          return cancel(s, p)
        case 'AGENT_RESULT':
          return result(s, e.transcript, p)
        case 'AGENT_ERROR':
          return fail(s, errorKind(e.reason), false)
        case 'TIMER':
          if (e.name === 'micReady' && s.phase === 'opening') return fail(s, 'micMissing', true)
          if (e.name === 'warn' && s.phase === 'listening') return { state: s, effects: [{ type: 'heading', key: 'wrappingUp' }] }
          if (e.name === 'max') return release(s, p)
          return same(s)
        default:
          return same(s)
      }
    }

    case 'finalizing': {
      switch (e.type) {
        case 'AGENT_PARTIAL':
          return {
            state: { ...s, stable: e.stable, tail: e.tail },
            effects: s.panelOpen ? [{ type: 'text', stable: e.stable, tail: e.tail, final: false }] : []
          }
        case 'AGENT_RESULT':
          return result(s, e.transcript, p)
        case 'AGENT_ERROR':
          return fail(s, errorKind(e.reason), false)
        case 'KEY_CANCEL':
        case 'STOP':
          return cancel(s, p)
        case 'TIMER':
          if (e.name === 'panelWait' && s.panelOpen) {
            return {
              state: { ...s, panelOpen: false },
              effects: [{ type: 'closePanel', outcome: 'submit' }, { type: 'pendingStatus', text: heard(s) }]
            }
          }
          if (e.name === 'final') {
            const text = heard(s)
            return text ? submit(s, text, true) : fail(s, 'sttFailed', true)
          }
          return same(s)
        default:
          return same(s)
      }
    }
  }
  return same(s)
}
