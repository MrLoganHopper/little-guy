// The History view inside the bubble: your questions from the last 7 days,
// grouped by day and conversation. Click one to read the answer again.

import { useEffect, useMemo, useState } from 'react'
import { dayLabel, type HistoryEntry } from '@shared/history'

interface Props {
  entries: HistoryEntry[]
  onAsk(question: string): void
  onBack(): void
}

// Point and lesson answers already say what they were ("Pointed at...", "Lesson: ...").
const KIND_LABEL: Record<HistoryEntry['kind'], string> = {
  answer: '',
  say: '',
  point: '',
  lesson: '',
  draw: 'Drawing',
  error: 'Problem'
}

/** First two lines, so a summary previews as "Calendar: 10:00 ACAD 325 lecture". */
function preview(answer: string): string {
  return answer.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 2).join(' ')
}

function time(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
}

export function HistoryPanel({ entries, onAsk, onBack }: Props) {
  const [open, setOpen] = useState<HistoryEntry | null>(null)

  // Newest first, grouped by day; a gap marks a new conversation inside a day.
  const groups = useMemo(() => {
    const out: { day: string; items: { entry: HistoryEntry; newTopic: boolean }[] }[] = []
    let prevTopic: number | null = null
    for (const entry of entries) {
      const day = dayLabel(entry.t)
      let g = out.at(-1)
      if (!g || g.day !== day) {
        g = { day, items: [] }
        out.push(g)
        prevTopic = null
      }
      g.items.push({ entry, newTopic: prevTopic !== null && entry.topic !== prevTopic })
      prevTopic = entry.topic
    }
    return out
  }, [entries])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      if (open) setOpen(null)
      else onBack()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onBack])

  if (open) {
    return (
      <div className="history">
        <div className="history-asked">{open.q}</div>
        <div className="history-answer">{open.a}</div>
        <div className="history-meta">
          {dayLabel(open.t)}, {time(open.t)}
        </div>
        <div className="bubble-actions">
          <button className="ghost" onClick={() => setOpen(null)}>
            Back
          </button>
          <button className="primary" onClick={() => onAsk(open.q)}>
            Ask again
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="history">
      {groups.length === 0 && <div className="history-empty">No questions in the last 7 days yet.</div>}
      <div className="history-list">
        {groups.map((g) => (
          <section key={g.day}>
            <div className="history-day">{g.day}</div>
            {g.items.map(({ entry, newTopic }) => (
              <button
                key={`${entry.t}-${entry.q}`}
                className={`history-item${newTopic ? ' new-topic' : ''}`}
                onClick={() => setOpen(entry)}
                title="Show the answer again"
              >
                <span className="history-time">{time(entry.t)}</span>
                <span className="history-q">{entry.q}</span>
                <span className="history-a">
                  {KIND_LABEL[entry.kind] ? `${KIND_LABEL[entry.kind]}: ` : ''}
                  {preview(entry.a)}
                </span>
              </button>
            ))}
          </section>
        ))}
      </div>
      <div className="bubble-actions">
        <button className="ghost" onClick={onBack}>
          Back to chat
        </button>
      </div>
    </div>
  )
}
