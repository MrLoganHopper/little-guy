// Little Guy's speech bubble. It lives inside the pet's element, so it moves
// with him for free. Text is typed out by writing to a DOM node directly,
// which avoids re-rendering React for every character.

import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { HistoryEntry } from '@shared/history'
import type { BubbleAction, VoiceActionId } from '@shared/ipc'
import type { TutorialInfo } from '@shared/protocol'
import { classifyLine } from '@shared/bubbleText'
import { isSendKey } from '@shared/keys'
import { HistoryPanel } from './HistoryPanel'

export type BubbleMode = 'chat' | 'status' | 'say' | 'point' | 'confirm' | 'draw' | 'history'

export interface BubbleState {
  mode: BubbleMode
  text: string
  tutorial?: TutorialInfo
  mood?: 'normal' | 'happy' | 'confused'
  guess?: boolean
  /** Assistant answer: wider, scrollable, stays until closed. */
  answer?: boolean
  confirmId?: string
  /** Confirm: offer "Always allow", and suggest it after two plain Allows. */
  canRemember?: boolean
  suggestRemember?: boolean
  /** Narrating a drawing: which beat, and whether it's finished. */
  draw?: { title: string; index: number; total: number; done: boolean }
  /** Chat input hint, e.g. after circling something. */
  placeholder?: string
  /** The question this bubble answers ("You asked: ..."). */
  asked?: string
  /** History mode: your recent questions and answers. */
  history?: HistoryEntry[]
  /** A spoken question is being answered: offer Edit next to Cancel. */
  voice?: { transcript: string }
  /** Buttons on voice error bubbles (Open settings, Type instead, Send it...). */
  actions?: BubbleAction[]
  /** Text the action buttons hand back (the transcript). */
  actionText?: string
  /** Chat box starts with this text (Edit after a voice question). */
  draft?: string
  key: number
}

export type Placement = { vertical: 'above' | 'below'; align: 'left' | 'center' | 'right' }

interface Props {
  bubble: BubbleState
  placement: Placement
  placeholder: string
  typewriter: boolean
  charsPerSecond: number
  onAsk(text: string): void
  onClose(): void
  onNext(): void
  onSkipCheck(): void
  onBack(): void
  onStop(): void
  onConfirm(approved: boolean, remember?: boolean): void
  onReply(): void
  onNewTopic(): void
  onHistory(): void
  /** A conversation is going; offer to start a new topic. */
  inConversation: boolean
  onLink(url: string): void
  onTyped?(): void
  onSkip(): void
  onReplay(): void
  onVoiceAction(id: VoiceActionId, text?: string): void
  /** Quiet line under the chat box ("Tip: hold L to talk instead"). */
  tip?: string
}

const URL_RE = /(https?:\/\/[^\s<>"')\]]+)/g

/** Append text to a node, turning web addresses into clickable links. */
function appendLinked(node: HTMLElement, text: string, onLink: (url: string) => void): void {
  for (const piece of text.split(URL_RE)) {
    if (/^https?:\/\//.test(piece)) {
      const a = document.createElement('a')
      a.textContent = piece.length > 60 ? piece.slice(0, 57) + '...' : piece
      a.title = piece
      a.href = '#'
      a.onclick = (e) => {
        e.preventDefault()
        onLink(piece)
      }
      node.appendChild(a)
    } else if (piece) {
      node.appendChild(document.createTextNode(piece))
    }
  }
}

/**
 * Write a reply into a node. Section headers ("Calendar:") show bold and
 * "+2 more" lines show quieter, so day summaries are easy to scan.
 */
function renderText(node: HTMLElement, text: string, onLink: (url: string) => void): void {
  node.textContent = ''
  const lines = text.split('\n')
  const structured = lines.some((l) => classifyLine(l) !== 'text')
  if (!structured) {
    appendLinked(node, text, onLink)
    return
  }
  lines.forEach((line, i) => {
    const kind = classifyLine(line)
    if (kind === 'text') {
      appendLinked(node, line, onLink)
      if (i < lines.length - 1) node.appendChild(document.createTextNode('\n'))
      return
    }
    const span = document.createElement('span')
    span.className = kind === 'section' ? 'line-section' : 'line-more'
    span.textContent = line.trim()
    node.appendChild(span)
  })
}

export function Bubble(props: Props) {
  const { bubble, placement } = props
  const textRef = useRef<HTMLSpanElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const [draft, setDraft] = useState('')
  // Long answers scroll; show a fade and a hint until you reach the end.
  const [more, setMore] = useState(false)

  useEffect(() => {
    const box = boxRef.current
    if (!box) return
    const update = () => setMore(box.scrollHeight - box.clientHeight > 4 && box.scrollTop + box.clientHeight < box.scrollHeight - 4)
    update()
    const ro = new ResizeObserver(update)
    ro.observe(box)
    if (textRef.current) ro.observe(textRef.current)
    box.addEventListener('scroll', update, { passive: true })
    return () => {
      ro.disconnect()
      box.removeEventListener('scroll', update)
    }
  }, [bubble.key, bubble.mode])

  useEffect(() => {
    const node = textRef.current
    if (!node) return
    const full = bubble.text
    const finish = () => {
      renderText(node, full, props.onLink)
      props.onTyped?.()
    }
    if (!props.typewriter || bubble.mode === 'status' || bubble.mode === 'confirm' || bubble.mode === 'history' || full.length < 4) {
      finish()
      return
    }
    let shown = 0
    const step = Math.max(1, Math.round(props.charsPerSecond / 30))
    node.textContent = ''
    const id = window.setInterval(() => {
      shown = Math.min(full.length, shown + step)
      node.textContent = full.slice(0, shown)
      if (shown >= full.length) {
        window.clearInterval(id)
        finish()
      }
    }, 1000 / 30)
    return () => window.clearInterval(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bubble.key, bubble.text])

  useEffect(() => {
    if (bubble.mode === 'chat') {
      const start = bubble.draft ?? ''
      setDraft(start)
      const t = window.setTimeout(() => {
        const el = inputRef.current
        if (!el) return
        el.focus()
        el.setSelectionRange(start.length, start.length)
      }, 30)
      return () => window.clearTimeout(t)
    }
    return undefined
  }, [bubble.mode, bubble.key])

  // The chat box grows with what you type (1 to 5 lines), then scrolls.
  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.style.height = 'auto'
    const css = getComputedStyle(el)
    const line = parseFloat(css.lineHeight) || 20
    const padding = parseFloat(css.paddingTop) + parseFloat(css.paddingBottom)
    const border = el.offsetHeight - el.clientHeight
    const max = line * 5 + padding + border
    el.style.height = `${Math.min(el.scrollHeight + border, max)}px`
    el.style.overflowY = el.scrollHeight + border > max ? 'auto' : 'hidden'
  }, [draft, bubble.mode])

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter sends; Shift+Enter starts a new line.
    if (isSendKey({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing })) {
      e.preventDefault()
      if (draft.trim()) props.onAsk(draft.trim())
    }
    if (e.key === 'Escape') props.onClose()
  }

  const t = bubble.tutorial
  const inTutorial = !!t && !t.finished
  const d = bubble.draw

  return (
    <div
      className={`bubble ${placement.vertical} align-${placement.align} mood-${bubble.mood ?? 'normal'} mode-${bubble.mode}${bubble.answer || bubble.mode === 'confirm' || bubble.mode === 'history' || (bubble.mode === 'chat' && draft.length > 80) ? ' wide' : ''}`}
      data-interactive
      role="dialog"
    >
      {d && (
        <div className="bubble-meta">
          <span className="bubble-title">{d.title || 'Let me show you'}</span>
          {d.total > 1 && (
            <span className="bubble-step">
              {d.index + 1} / {d.total}
            </span>
          )}
        </div>
      )}
      {t && (
        <div className="bubble-meta">
          <span className="bubble-title">{t.title}</span>
          {!t.finished && (
            <span className="bubble-step">
              {t.index + 1} / {t.total}
            </span>
          )}
        </div>
      )}
      {bubble.asked && bubble.mode !== 'chat' && bubble.mode !== 'history' && (
        <div className="bubble-asked" title={bubble.asked}>
          You asked: {bubble.asked}
        </div>
      )}
      {bubble.mode === 'history' && (
        <div className="bubble-meta">
          <span className="bubble-title">Your recent questions</span>
        </div>
      )}
      {bubble.mode === 'history' && (
        <HistoryPanel entries={bubble.history ?? []} onAsk={props.onAsk} onBack={props.onReply} />
      )}
      <div ref={boxRef} className="bubble-text" hidden={bubble.mode === 'history'}>
        {bubble.mode === 'status' && <span className="dots" aria-hidden />}
        <span ref={textRef} />
      </div>
      {bubble.mode === 'confirm' && bubble.canRemember && bubble.suggestRemember && (
        <div className="bubble-suggest">You&apos;ve allowed this twice. Want me to stop asking for it?</div>
      )}
      {more && (
        <div className="bubble-more" aria-hidden>
          Scroll for more
        </div>
      )}
      {bubble.mode === 'chat' && (
        <textarea
          ref={inputRef}
          className="bubble-input"
          rows={1}
          value={draft}
          placeholder={bubble.placeholder ?? props.placeholder}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKey}
          spellCheck={false}
          aria-label="Ask Little Guy (Enter to send, Shift+Enter for a new line)"
        />
      )}
      {bubble.mode === 'chat' && props.tip && <div className="bubble-tip">{props.tip}</div>}
      <div className="bubble-actions">
        {bubble.mode === 'say' &&
          bubble.actions?.map((a) => (
            <button key={a.id} className={a.primary ? 'primary' : 'ghost'} onClick={() => props.onVoiceAction(a.id, bubble.actionText)}>
              {a.label}
            </button>
          ))}
        {inTutorial && t.index > 0 && (
          <button className="ghost" onClick={props.onBack}>
            Back
          </button>
        )}
        {inTutorial && (t.checking || t.checkFailed) && (
          <button className="ghost" title="Move on without waiting for my check" onClick={props.onSkipCheck}>
            Skip check
          </button>
        )}
        {inTutorial && t.checkFailed && !t.checking && (
          <button className="primary" title="I've done it now: check again" onClick={props.onNext}>
            Check again
          </button>
        )}
        {inTutorial && !t.checking && !t.checkFailed && (
          <button className="primary" onClick={props.onNext}>
            {t.isLast ? 'Finish' : 'Next'}
          </button>
        )}
        {inTutorial && (
          <button className="ghost" onClick={props.onStop}>
            Stop
          </button>
        )}
        {d && !d.done && (
          <button className="ghost" onClick={props.onSkip}>
            Skip
          </button>
        )}
        {d && d.done && (
          <>
            <button className="ghost" onClick={props.onReplay}>
              Replay
            </button>
            <button className="ghost" onClick={props.onReply}>
              Reply
            </button>
            <button className="primary" onClick={props.onClose}>
              Got it
            </button>
          </>
        )}
        {!inTutorial && bubble.mode === 'point' && (
          <button className="primary" onClick={props.onClose}>
            Got it
          </button>
        )}
        {bubble.mode === 'confirm' && (
          <>
            <button className="ghost" onClick={() => props.onConfirm(false)}>
              Don&apos;t allow
            </button>
            {bubble.canRemember && (
              <button
                className={bubble.suggestRemember ? 'outline' : 'ghost'}
                title="Do this without asking next time. Undo it in right-click > Connections > Manage permissions."
                onClick={() => props.onConfirm(true, true)}
              >
                Always allow
              </button>
            )}
            <button className="primary" onClick={() => props.onConfirm(true)}>
              Allow
            </button>
          </>
        )}
        {!inTutorial && bubble.mode === 'status' && bubble.voice && (
          <button className="ghost" title="Fix what I heard, then send it again" onClick={() => props.onVoiceAction('edit', bubble.voice?.transcript)}>
            Edit
          </button>
        )}
        {!inTutorial && bubble.mode === 'status' && (
          <button className="ghost" onClick={props.onStop}>
            Cancel
          </button>
        )}
        {!inTutorial && bubble.mode === 'chat' && (
          <button className="ghost" title="Your questions from the last 7 days" onClick={props.onHistory}>
            History
          </button>
        )}
        {!inTutorial && bubble.mode === 'chat' && props.inConversation && (
          <button className="ghost" title="Forget this conversation" onClick={props.onNewTopic}>
            New topic
          </button>
        )}
        {!inTutorial && bubble.mode === 'say' && bubble.answer && (
          <button className="primary" onClick={props.onReply}>
            Reply
          </button>
        )}
        {!inTutorial && bubble.mode === 'chat' && (
          <button className="primary" disabled={!draft.trim()} onClick={() => props.onAsk(draft.trim())}>
            Ask
          </button>
        )}
      </div>
      {!inTutorial && bubble.mode !== 'status' && bubble.mode !== 'confirm' && (
        <button className="bubble-close" aria-label="Close" onClick={bubble.mode === 'history' ? props.onReply : props.onClose}>
          ×
        </button>
      )}
    </div>
  )
}
