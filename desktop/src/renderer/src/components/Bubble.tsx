// Little Guy's speech bubble. It lives inside the pet's element, so it moves
// with him for free. Text is typed out by writing to a DOM node directly,
// which avoids re-rendering React for every character.

import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { TutorialInfo } from '@shared/protocol'

export type BubbleMode = 'chat' | 'status' | 'say' | 'point' | 'confirm'

export interface BubbleState {
  mode: BubbleMode
  text: string
  tutorial?: TutorialInfo
  mood?: 'normal' | 'happy' | 'confused'
  guess?: boolean
  /** Assistant answer: wider, scrollable, stays until closed. */
  answer?: boolean
  confirmId?: string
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
  onBack(): void
  onStop(): void
  onConfirm(approved: boolean): void
  onReply(): void
  onNewTopic(): void
  /** A conversation is going; offer to start a new topic. */
  inConversation: boolean
  onLink(url: string): void
  onTyped?(): void
}

const URL_RE = /(https?:\/\/[^\s<>"')\]]+)/g

/** Write text into a node, turning web addresses into clickable links. */
function renderText(node: HTMLElement, text: string, onLink: (url: string) => void): void {
  node.textContent = ''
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

export function Bubble(props: Props) {
  const { bubble, placement } = props
  const textRef = useRef<HTMLSpanElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const [draft, setDraft] = useState('')

  useEffect(() => {
    const node = textRef.current
    if (!node) return
    const full = bubble.text
    const finish = () => {
      renderText(node, full, props.onLink)
      props.onTyped?.()
    }
    if (!props.typewriter || bubble.mode === 'status' || bubble.mode === 'confirm' || full.length < 4) {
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
      setDraft('')
      const t = window.setTimeout(() => inputRef.current?.focus(), 30)
      return () => window.clearTimeout(t)
    }
    return undefined
  }, [bubble.mode, bubble.key])

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && draft.trim()) props.onAsk(draft.trim())
    if (e.key === 'Escape') props.onClose()
  }

  const t = bubble.tutorial
  const inTutorial = !!t && !t.finished

  return (
    <div
      className={`bubble ${placement.vertical} align-${placement.align} mood-${bubble.mood ?? 'normal'} mode-${bubble.mode}${bubble.answer || bubble.mode === 'confirm' ? ' wide' : ''}`}
      data-interactive
      role="dialog"
    >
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
      <div className="bubble-text">
        {bubble.mode === 'status' && <span className="dots" aria-hidden />}
        <span ref={textRef} />
      </div>
      {bubble.mode === 'chat' && (
        <input
          ref={inputRef}
          className="bubble-input"
          value={draft}
          placeholder={props.placeholder}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKey}
          spellCheck={false}
        />
      )}
      <div className="bubble-actions">
        {inTutorial && t.index > 0 && (
          <button className="ghost" onClick={props.onBack}>
            Back
          </button>
        )}
        {inTutorial && (
          <button className="primary" onClick={props.onNext}>
            {t.isLast ? 'Finish' : 'Next'}
          </button>
        )}
        {inTutorial && (
          <button className="ghost" onClick={props.onStop}>
            Stop
          </button>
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
            <button className="primary" onClick={() => props.onConfirm(true)}>
              Allow
            </button>
          </>
        )}
        {!inTutorial && bubble.mode === 'status' && (
          <button className="ghost" onClick={props.onStop}>
            Cancel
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
        <button className="bubble-close" aria-label="Close" onClick={props.onClose}>
          ×
        </button>
      )}
    </div>
  )
}
