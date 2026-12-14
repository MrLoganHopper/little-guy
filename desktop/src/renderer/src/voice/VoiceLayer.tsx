// Push-to-talk panel. When you hold L, Little Guy dives into a centered,
// hand-drawn card with a live waveform and the words he's hearing; when you
// let go it shrinks back into him and he starts thinking.
//
// Rules this file keeps (SPEC D-4, D-5):
//  * nothing in here is clickable (no data-interactive, no buttons), so the
//    overlay stays click-through and your app keeps keyboard focus;
//  * the morph animates only transform and opacity (Web Animations API);
//  * with Windows' "Animation effects" off it's a short crossfade instead.
//
// Main decides *when* (main/voice.ts); this file decides *how it looks*.

import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import type { Rect } from '@shared/geometry'
import type { VoiceUiCommand } from '@shared/ipc'
import { RoughFrame } from './RoughFrame'
import { Waveform, type WaveformHandle } from './Waveform'

export type VoiceOutcome = 'submit' | 'cancel' | 'misfire' | 'error'

export interface VoiceLayerHandle {
  command(cmd: VoiceUiCommand): void
  /** Is the panel on screen (or animating)? */
  readonly active: boolean
}

interface Props {
  workArea: Rect
  accent: string
  paper: string
  /** Little Guy's current box, the start and end of the morph. */
  petBox(): Rect | null
  /** Hide or show the pet sprite (he "becomes" the panel). */
  petSprite(): HTMLElement | null
  onOpen(): void
  onClosed(outcome: VoiceOutcome): void
}

type Phase = 'hidden' | 'expanding' | 'open' | 'collapsing'

const EXPAND_MS = 300
const COLLAPSE_MS = 220
const FADE_MS = 120
const PANEL_H = 220
const WAVE_H = 56

function panelRect(area: Rect): Rect {
  const width = Math.round(Math.max(420, Math.min(680, area.width * 0.4)))
  return {
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(area.y + (area.height - PANEL_H) / 2),
    width,
    height: PANEL_H
  }
}

function reducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
}

/** transform that puts the panel exactly over the pet's box. */
function towardPet(panel: Rect, pet: Rect): string {
  const dx = pet.x + pet.width / 2 - (panel.x + panel.width / 2)
  const dy = pet.y + pet.height / 2 - (panel.y + panel.height / 2)
  return `translate(${dx}px, ${dy}px) scale(${pet.width / panel.width}, ${pet.height / panel.height})`
}

export const VoiceLayer = forwardRef<VoiceLayerHandle, Props>(function VoiceLayer(props, ref) {
  const [phase, setPhase] = useState<Phase>('hidden')
  const [heading, setHeading] = useState('Listening...')
  const [stable, setStable] = useState('')
  const [tail, setTail] = useState('')
  const [final, setFinal] = useState(false)
  const [live, setLive] = useState(false)
  const [waiting, setWaiting] = useState('')
  const [cloud, setCloud] = useState(false)
  const [announce, setAnnounce] = useState('')
  /** Bumps on every open so the expand runs after the panel has mounted. */
  const [opened, setOpened] = useState(0)
  const needsExpand = useRef(false)

  const sidRef = useRef(0)
  const phaseRef = useRef<Phase>('hidden')
  const frameRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const waveRef = useRef<WaveformHandle>(null)
  const anim = useRef<Animation | null>(null)
  const pendingText = useRef<{ stable: string; tail: string; final: boolean } | null>(null)
  const textRaf = useRef(0)
  const propsRef = useRef(props)
  propsRef.current = props

  const rect = panelRect(props.workArea)
  const rectRef = useRef(rect)
  rectRef.current = rect

  const go = (p: Phase) => {
    phaseRef.current = p
    setPhase(p)
  }

  // ----- morph -----------------------------------------------------------------
  const finishClose = useCallback((outcome: VoiceOutcome) => {
    anim.current = null
    go('hidden')
    setLive(false)
    propsRef.current.onClosed(outcome)
  }, [])

  const expand = useCallback(() => {
    const frame = frameRef.current
    const content = contentRef.current
    const sprite = propsRef.current.petSprite()
    const pet = propsRef.current.petBox()
    if (!frame || !content) return
    const panel = rectRef.current
    go('expanding')
    if (reducedMotion() || !pet) {
      sprite?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: FADE_MS, fill: 'forwards' })
      content.animate([{ opacity: 0 }, { opacity: 1 }], { duration: FADE_MS, fill: 'both' })
      anim.current = frame.animate([{ opacity: 0 }, { opacity: 1 }], { duration: FADE_MS, fill: 'both' })
    } else {
      sprite?.animate([{ opacity: 1, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(1.3)' }], {
        duration: 120,
        easing: 'ease-in',
        fill: 'forwards'
      })
      content.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 140, delay: 180, fill: 'both' })
      anim.current = frame.animate(
        [
          { transform: towardPet(panel, pet), opacity: 0.6 },
          { transform: 'none', opacity: 1 }
        ],
        { duration: EXPAND_MS, easing: 'cubic-bezier(0.34, 1.56, 0.64, 1)', fill: 'both' }
      )
    }
    const mine = anim.current
    mine.onfinish = () => {
      if (anim.current === mine && phaseRef.current === 'expanding') go('open')
    }
  }, [])

  const collapse = useCallback(
    (outcome: VoiceOutcome) => {
      const frame = frameRef.current
      const content = contentRef.current
      const sprite = propsRef.current.petSprite()
      const restoreSprite = () => {
        sprite?.getAnimations().forEach((a) => a.cancel())
        sprite?.animate([{ opacity: 0, transform: 'scale(0.85)' }, { opacity: 1, transform: 'scale(1)' }], {
          duration: reducedMotion() ? FADE_MS : 160,
          easing: 'ease-out'
        })
      }
      if (!frame || !content || phaseRef.current === 'hidden') {
        restoreSprite()
        finishClose(outcome)
        return
      }
      // Let go while still expanding: run the same animation backwards.
      if (phaseRef.current === 'expanding' && anim.current) {
        const back = anim.current
        go('collapsing')
        back.onfinish = () => {
          restoreSprite()
          finishClose(outcome)
        }
        back.reverse()
        return
      }
      go('collapsing')
      const pet = propsRef.current.petBox()
      let a: Animation
      if (reducedMotion() || !pet) {
        a = frame.animate([{ opacity: 1 }, { opacity: 0 }], { duration: FADE_MS, fill: 'both' })
      } else {
        content.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 80, fill: 'both' })
        a = frame.animate(
          [
            { transform: 'none', opacity: 1 },
            { transform: towardPet(rectRef.current, pet), opacity: 0.4 }
          ],
          { duration: COLLAPSE_MS, easing: 'cubic-bezier(0.55, 0, 0.75, 0)', fill: 'both' }
        )
      }
      anim.current = a
      a.onfinish = () => {
        if (anim.current !== a) return
        restoreSprite()
        finishClose(outcome)
      }
    },
    [finishClose]
  )

  // ----- live text: at most one DOM update per frame -----------------------------------
  const queueText = (next: { stable: string; tail: string; final: boolean }) => {
    pendingText.current = next
    if (textRaf.current) return
    textRaf.current = requestAnimationFrame(() => {
      textRaf.current = 0
      const t = pendingText.current
      if (!t) return
      setStable(t.stable)
      setTail(t.tail)
      setFinal(t.final)
      if (t.final) setAnnounce(t.stable)
    })
  }

  useEffect(() => () => cancelAnimationFrame(textRaf.current), [])

  useLayoutEffect(() => {
    if (needsExpand.current && frameRef.current) {
      needsExpand.current = false
      expand()
    }
  }, [opened, phase, expand])

  // ----- commands from main -------------------------------------------------------------
  useImperativeHandle(
    ref,
    () => ({
      get active() {
        return phaseRef.current !== 'hidden'
      },
      command(cmd: VoiceUiCommand) {
        if (cmd.kind === 'open') {
          if (anim.current) anim.current.onfinish = null
          anim.current?.cancel()
          anim.current = null
          sidRef.current = cmd.sid
          setHeading(cmd.heading)
          setCloud(cmd.cloud)
          setStable('')
          setTail('')
          setFinal(false)
          setLive(false)
          setWaiting('')
          setAnnounce('Listening')
          pendingText.current = null
          propsRef.current.onOpen()
          needsExpand.current = true
          go('expanding') // mount the panel; the layout effect below starts the morph
          setOpened((n) => n + 1)
          return
        }
        if (cmd.sid !== sidRef.current) return // a late message from an old session
        switch (cmd.kind) {
          case 'micLive':
            setLive(true)
            setWaiting(cmd.streaming ? '' : cmd.waiting)
            waveRef.current?.setLive(true)
            break
          case 'level':
            waveRef.current?.level(cmd.rms)
            break
          case 'text':
            queueText({ stable: cmd.stable, tail: cmd.tail, final: cmd.final })
            break
          case 'heading':
            setHeading(cmd.text)
            if (/got it|okay|never mind/i.test(cmd.text)) waveRef.current?.setLive(false)
            break
          case 'close':
            waveRef.current?.setLive(false)
            collapse(cmd.outcome)
            break
        }
      }
    }),
    [expand, collapse]
  )

  if (phase === 'hidden') {
    return (
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {announce}
      </div>
    )
  }

  const words = `${stable}${tail}`.trim()
  return (
    <>
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {announce}
      </div>
      <div
        ref={frameRef}
        className="voice-panel"
        style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}
        aria-hidden
      >
        <RoughFrame width={rect.width} height={rect.height} stroke={props.accent} fill={props.paper} />
        <div ref={contentRef} className="voice-content" style={{ opacity: 0 }}>
          <div className="voice-heading">
            <MicGlyph color={props.accent} />
            <span>{heading}</span>
            {cloud && <span className="voice-cloud">(cloud)</span>}
          </div>
          <div className={`voice-text${final ? ' final' : ''}`} aria-live="off">
            <div className="voice-text-inner">
              {words ? (
                <>
                  <span className="settled">{stable}</span>
                  <span className="tentative">{tail}</span>
                </>
              ) : (
                <span className="waiting">{live ? waiting : ''}</span>
              )}
            </div>
          </div>
          <Waveform ref={waveRef} width={rect.width - 48} height={WAVE_H} color={props.accent} />
        </div>
      </div>
    </>
  )
})

/** A little hand-drawn microphone for the heading. */
function MicGlyph({ color }: { color: string }) {
  return (
    <svg width="22" height="26" viewBox="0 0 22 26" aria-hidden>
      <g fill="none" stroke={color} strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
        <path d="M7.2 5.5c0-2.4 1.7-3.9 3.9-3.9s3.8 1.6 3.7 4l.1 6.6c0 2.3-1.6 3.9-3.8 3.9s-3.9-1.7-3.9-4z" />
        <path d="M3.3 11.4c.2 4.6 3.4 7.6 7.8 7.6s7.5-3.1 7.6-7.7" />
        <path d="M11.1 19.2v4.4M7.4 23.9h7.5" />
      </g>
    </svg>
  )
}
