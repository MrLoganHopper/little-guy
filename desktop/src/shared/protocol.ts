// Messages between Electron and the Python agent (newline-delimited JSON over stdio).
// The reference with examples lives in docs/PROTOCOL.md. Keep both in sync.

import type { Drawing } from './drawing'

export type Units = 'physical_px' | 'dip'

export interface Bounds {
  x: number
  y: number
  width: number
  height: number
}

export interface ScreenTarget {
  units: Units
  bounds: Bounds
  label: string
  source: 'accessibility' | 'ai-pick' | 'vision' | 'scripted' | 'debug'
  role?: string
  score?: number
}

export interface TutorialInfo {
  id: string
  title: string
  index: number
  total: number
  isLast: boolean
  finished?: boolean
  /** This step has a check: Little Guy confirms it worked before moving on. */
  hasCheck?: boolean
  /** Set by Electron while a check runs, and after one fails (Next becomes Skip check). */
  checking?: boolean
  checkFailed?: boolean
}

export interface TutorialSummary {
  id: string
  title: string
  steps: number
  app?: string | null
}

/** Electron -> Python requests. Each gets exactly one terminal reply. */
export type AgentRequestType =
  | 'ping'
  | 'ask'
  | 'locate'
  | 'tutorial.list'
  | 'tutorial.start'
  | 'tutorial.next'
  | 'tutorial.back'
  | 'tutorial.repeat'
  | 'tutorial.stop'
  | 'tutorial.verify'
  | 'debug.cursor'
  | 'debug.elements'
  | 'connections.status'
  | 'conversation.reset'
  | 'permissions.list'
  | 'permissions.revoke'
  | 'watch.click'
  | 'chatgpt.signin'
  | 'chatgpt.signout'

export type AgentStatusState = 'searching' | 'thinking' | 'looking' | 'working' | 'waiting'

export interface StatusEvent {
  id: string
  type: 'status'
  state: AgentStatusState
  text?: string
}

export interface ResultEvent {
  id: string
  type: 'result'
  action: 'point_at' | 'say' | 'draw' | 'none'
  target?: ScreenTarget
  instruction?: string
  text?: string
  note?: string
  missing?: boolean
  /** An assistant answer (not a pointing instruction): show it wide and keep it up. */
  answer?: boolean
  /** action "draw": marks on screen (physical px) or a whiteboard diagram. */
  drawing?: Drawing
  /** watch.click: true when the user clicked the target. */
  clicked?: boolean
  /** tutorial.verify: did the step work, what still looks wrong, and how it was checked. */
  verified?: boolean
  hint?: string
  how?: 'accessibility' | 'vision' | 'skipped' | 'unsure' | 'timeout'
  tutorial?: TutorialInfo
  tutorials?: TutorialSummary[]
  [key: string]: unknown
}

export interface ErrorEvent {
  id: string
  type: 'error'
  reason: string
  message: string
}

/** Python asks the user to approve an action (e.g. sending a message). Not terminal. */
export interface ConfirmEvent {
  id: string
  type: 'confirm'
  confirmId: string
  text: string
  server?: string
  tool?: string
  /** What "Always allow" would cover (e.g. "send_message"). */
  action?: string | null
  /** Offer the Always allow button (never for deleting or paying). */
  canRemember?: boolean
  /** Approved this twice already: suggest Always allow. */
  suggestRemember?: boolean
}

/** One saved "Always allow" (customize/permissions.jsonc). */
export interface SavedPermission {
  connection: string
  action: string
  since?: string | null
}

export interface CancelledEvent {
  id: string
  type: 'cancelled'
}

export interface ReadyEvent {
  type: 'ready'
  version: string
  python: string
  adapter: string
  dpi: string
  ai: string
}

export type TerminalEvent = ResultEvent | ErrorEvent | CancelledEvent
export type AgentEvent = StatusEvent | ConfirmEvent | TerminalEvent | ReadyEvent

export function isTerminal(ev: AgentEvent): ev is TerminalEvent {
  return ev.type === 'result' || ev.type === 'error' || ev.type === 'cancelled'
}
