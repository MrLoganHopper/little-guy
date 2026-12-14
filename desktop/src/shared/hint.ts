// When Little Guy shows the "hold L to talk" hint (pure, unit tested).
// The renderer counts only awake, idle time and asks these two functions.

export interface HintParams {
  enabled: boolean
  firstAfterMs: number
  backoffMinutes: number[]
  maxPerSession: number
}

export interface HintCounters {
  /** Voice was used successfully once: never hint again. */
  discovered: boolean
  /** Can voice work right now (key helper running, speech engine loaded)? */
  available: boolean
  /** Hints shown since the app started. */
  shownThisSession: number
  /** Hints shown ever (persisted). */
  shownEver: number
}

/**
 * Idle milliseconds to wait before the next hint, or null for "no more hints".
 * First hint ever: firstAfterMs. After that the gaps grow (5, 15, 30 min by
 * default, then stay at the last step), counted across app restarts.
 */
export function nextHintDelay(c: HintCounters, p: HintParams): number | null {
  if (!p.enabled || c.discovered || !c.available) return null
  if (c.shownThisSession >= p.maxPerSession) return null
  if (c.shownEver === 0) return p.firstAfterMs
  const steps = p.backoffMinutes.length ? p.backoffMinutes : [30]
  return steps[Math.min(c.shownEver - 1, steps.length - 1)] * 60_000
}

export interface PetActivity {
  state: string
  busy: boolean
  moving: boolean
  bubbleOpen: boolean
  dragging: boolean
  voiceActive: boolean
  grounded: boolean
}

/** The hint plays only when nothing else is going on (SPEC FR-O1). */
export function canShowHint(a: PetActivity): boolean {
  return a.state === 'idle' && !a.busy && !a.moving && !a.bubbleOpen && !a.dragging && !a.voiceActive && a.grounded
}
