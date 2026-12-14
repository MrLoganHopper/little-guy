// Chat history: one JSON object per line in logs/history.jsonl.
// Pure helpers here (unit tested); file access lives in main/history.ts.

import type { ResultEvent, TerminalEvent } from './protocol'

export type HistoryKind = 'answer' | 'point' | 'lesson' | 'draw' | 'say' | 'error'

export interface HistoryEntry {
  /** ISO time the answer arrived. */
  t: string
  /** The question as typed. */
  q: string
  kind: HistoryKind
  /** The answer, or what Little Guy did ("Pointed at New folder: ..."). */
  a: string
  /** Bumped on New topic and after a quiet spell, so the panel can group conversations. */
  topic: number
  /** Asked by voice (hold L) rather than typed. */
  via?: 'voice'
}

export const HISTORY_DAYS = 7
export const HISTORY_MAX_ENTRIES = 500
const MAX_TEXT = 2000

function clip(text: string, max = MAX_TEXT): string {
  return text.length > max ? `${text.slice(0, max - 3)}...` : text
}

/** What to remember about one question's final reply (null: nothing worth saving). */
export function entryFor(
  question: string,
  ev: TerminalEvent,
  topic: number,
  now = new Date(),
  via?: 'voice'
): HistoryEntry | null {
  if (ev.type === 'cancelled') return null
  const base = { t: now.toISOString(), q: clip(question, 1000), topic, ...(via ? { via } : {}) }
  if (ev.type === 'error') return { ...base, kind: 'error', a: clip(ev.message) }
  const r = ev as ResultEvent
  const lesson = r.tutorial && !r.tutorial.finished ? r.tutorial : null
  if (lesson) {
    const first = r.instruction ?? r.text ?? ''
    return { ...base, kind: 'lesson', a: clip(`Lesson: ${lesson.title} (${lesson.total} steps). ${first}`.trim()) }
  }
  if (r.action === 'point_at' && r.target) {
    return { ...base, kind: 'point', a: clip(`Pointed at ${r.target.label}. ${r.instruction ?? ''}`.trim()) }
  }
  if (r.action === 'draw') return { ...base, kind: 'draw', a: clip(r.text ?? 'Drew a picture to explain.') }
  if (r.action === 'say' && r.text) return { ...base, kind: r.answer ? 'answer' : 'say', a: clip(r.text) }
  return null
}

function isEntry(v: unknown): v is HistoryEntry {
  if (!v || typeof v !== 'object') return false
  const e = v as Record<string, unknown>
  return typeof e.t === 'string' && typeof e.q === 'string' && typeof e.a === 'string' && typeof e.kind === 'string'
}

/** Entries from the last `days` days, newest first. Broken lines are skipped. */
export function parseHistory(text: string, days = HISTORY_DAYS, now = Date.now()): HistoryEntry[] {
  const since = now - days * 86_400_000
  const out: HistoryEntry[] = []
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    try {
      const v = JSON.parse(line) as unknown
      if (!isEntry(v)) continue
      const at = Date.parse(v.t)
      if (Number.isNaN(at) || at < since) continue
      out.push({ ...v, topic: typeof v.topic === 'number' ? v.topic : 0 })
    } catch {
      // a half-written or hand-edited line: skip it
    }
  }
  return out.sort((a, b) => b.t.localeCompare(a.t))
}

/** Keep only the last `max` lines of the file. Returns null when nothing needs trimming. */
export function trimHistory(text: string, max = HISTORY_MAX_ENTRIES): string | null {
  const lines = text.split(/\r?\n/).filter((l) => l.trim())
  if (lines.length <= max) return null
  return lines.slice(-max).join('\n') + '\n'
}

/** The highest topic number in the file, so numbering carries on after a restart. */
export function lastTopic(text: string): number {
  let max = 0
  for (const line of text.split(/\r?\n/)) {
    const m = /"topic":(\d+)/.exec(line)
    if (m) max = Math.max(max, Number(m[1]))
  }
  return max
}

/** "Today", "Yesterday" or "Mon, Nov 23", in local time. */
export function dayLabel(iso: string, now = new Date()): string {
  const d = new Date(iso)
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diff = Math.round((start(now) - start(d)) / 86_400_000)
  if (diff === 0) return 'Today'
  if (diff === 1) return 'Yesterday'
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
}
