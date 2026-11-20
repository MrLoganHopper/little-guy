// The overlay page: one per monitor. Holds the pet, its bubble and the
// target highlight, and reacts to commands from the main process.

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent
} from 'react'
import type { Rect } from '@shared/geometry'
import type { HudInfo, OverlayConfig, PetCommand } from '@shared/ipc'
import { pick, type Settings } from '@shared/settings'
import { Bubble, type BubbleState, type Placement } from './components/Bubble'
import { Highlight } from './components/Highlight'
import { Hud } from './components/Hud'
import { PetController } from './pet/PetController'

const api = window.littleGuy
let bubbleKey = 0

function themeVars(s: Settings): CSSProperties {
  const t = s.theme
  return {
    '--font': t.font,
    '--font-size': `${t.fontSize}px`,
    '--bubble-bg': t.bubbleBackground,
    '--bubble-text': t.bubbleText,
    '--accent': t.accent,
    '--accent-text': t.accentText,
    '--highlight': t.highlight,
    '--radius': `${t.radius}px`,
    '--bubble-max': `${s.bubble.maxWidth}px`,
    '--answer-max': `${s.bubble.answerMaxWidth}px`,
    '--shadow': t.shadow ? '0 6px 24px rgba(0,0,0,.18), 0 1px 3px rgba(0,0,0,.12)' : 'none'
  } as CSSProperties
}

export function App() {
  const [cfg, setCfg] = useState<OverlayConfig | null>(null)
  const [visible, setVisible] = useState(false)
  const [bubble, setBubble] = useState<BubbleState | null>(null)
  const [highlight, setHighlight] = useState<Rect | null>(null)
  const [hud, setHud] = useState<HudInfo | null>(null)
  const [placement, setPlacement] = useState<Placement>({ vertical: 'above', align: 'center' })
  const [interactive, setInteractiveState] = useState(false)
  const [inConversation, setInConversation] = useState(false)

  const rootRef = useRef<HTMLDivElement>(null)
  const flipRef = useRef<HTMLDivElement>(null)
  const motionRef = useRef<HTMLDivElement>(null)
  const spriteRef = useRef<HTMLDivElement>(null)
  const ctl = useRef<PetController | null>(null)
  const cfgRef = useRef<OverlayConfig | null>(null)
  const hideTimer = useRef<number | null>(null)
  const homeTimer = useRef<number | null>(null)
  const drag = useRef<{ dx: number; dy: number; startX: number; startY: number; moved: boolean } | null>(null)
  const pendingShow = useRef<{ x?: number; y?: number; entrance?: string } | null>(null)

  cfgRef.current = cfg
  const settings = cfg?.settings

  // ----- placement of the bubble relative to the pet -----------------------
  // When pointing, the target is above the pet, so the bubble goes below
  // (unless there's no room). Otherwise it sits above him.
  const updatePlacement = useCallback((prefer: 'above' | 'below' = 'above') => {
    const c = ctl.current
    const conf = cfgRef.current
    if (!c || !conf) return
    const max = conf.settings.bubble.maxWidth
    const roomBelow = conf.height - (c.y + c.pet.height) > 150
    const roomAbove = c.y > 170
    const vertical = prefer === 'below' ? (roomBelow ? 'below' : 'above') : roomAbove ? 'above' : 'below'
    const cx = c.x + c.pet.width / 2
    const align = cx - max / 2 < 8 ? 'left' : cx + max / 2 > conf.width - 8 ? 'right' : 'center'
    setPlacement((p) => (p.vertical === vertical && p.align === align ? p : { vertical, align }))
  }, [])

  // ----- timers ------------------------------------------------------------
  const clearTimers = () => {
    if (hideTimer.current) window.clearTimeout(hideTimer.current)
    if (homeTimer.current) window.clearTimeout(homeTimer.current)
    hideTimer.current = homeTimer.current = null
  }

  const dismiss = useCallback((goHome = true) => {
    clearTimers()
    setBubble(null)
    setHighlight(null)
    const c = ctl.current
    if (!c) return
    c.setBusy(false)
    if (c.state === 'point' || c.state === 'think' || c.state === 'talk' || c.state === 'confused') c.setState('idle')
    const wait = cfgRef.current?.settings.behavior.goHomeAfterMs ?? 0
    if (goHome && c.home && (Math.abs(c.x - c.home.x) > 4 || Math.abs(c.y - c.home.y) > 4)) {
      homeTimer.current = window.setTimeout(() => void c.goHome().then(() => updatePlacement()), wait)
    } else if (!c.home) {
      // You dragged him somewhere during the session: stay there (or drop to the ground).
      homeTimer.current = window.setTimeout(() => void c.fall().then(() => {
        c.home = { x: c.x, y: c.y }
        updatePlacement()
      }), wait)
    }
  }, [updatePlacement])

  const autoHide = useCallback((ms: number) => {
    if (hideTimer.current) window.clearTimeout(hideTimer.current)
    hideTimer.current = window.setTimeout(() => dismiss(true), ms)
  }, [dismiss])

  const showBubble = (b: Omit<BubbleState, 'key'>) => setBubble({ ...b, key: ++bubbleKey })

  // ----- commands from main -------------------------------------------------
  const handle = useCallback(async (cmd: PetCommand) => {
    const conf = cfgRef.current
    const c = ctl.current
    if (cmd.kind === 'show') {
      setVisible(true)
      if (!c) {
        pendingShow.current = cmd
        return
      }
      const start = c.startPosition()
      c.place(cmd.x ?? start.x, cmd.y ?? start.y)
      if (cmd.entrance === 'poof') c.poof()
      c.rest()
      updatePlacement()
      return
    }
    if (cmd.kind === 'hide') {
      clearTimers()
      setVisible(false)
      setBubble(null)
      setHighlight(null)
      return
    }
    if (!c || !conf) return
    const s = conf.settings
    clearTimers()

    switch (cmd.kind) {
      case 'openChat':
        setVisible(true)
        c.touch()
        c.setState('wave', true)
        setHighlight(null)
        showBubble({ mode: 'chat', text: pick(s.personality.greeting, 'Hi!') })
        updatePlacement()
        api.focus()
        break
      case 'status':
        c.setBusy(true)
        setHighlight(null)
        if (!c.moving) c.setState('think')
        showBubble({ mode: 'status', text: cmd.text })
        break
      case 'point': {
        c.setBusy(true)
        setBubble(null)
        setHighlight(null)
        const arrived = await c.pointAt(cmd.target)
        if (!arrived) return
        updatePlacement('below')
        if (s.highlight.enabled) setHighlight(cmd.target)
        const text = cmd.lead ? `${cmd.lead} ${cmd.instruction}` : cmd.instruction
        showBubble({ mode: 'point', text, tutorial: cmd.tutorial, guess: cmd.guess })
        // Stays up until you press Got it or X (or the lesson moves on).
        break
      }
      case 'say': {
        c.setBusy(!!cmd.tutorial)
        setHighlight(null)
        const state = cmd.mood === 'happy' ? 'happy' : cmd.mood === 'confused' ? 'confused' : 'talk'
        c.setState(state, true)
        if (cmd.answer) setInConversation(true)
        showBubble({ mode: 'say', text: cmd.text, tutorial: cmd.tutorial, mood: cmd.mood, answer: cmd.answer })
        updatePlacement()
        if (!cmd.sticky && !(cmd.tutorial && !cmd.tutorial.finished)) autoHide(s.bubble.autoHideMs)
        break
      }
      case 'confirm':
        // Python is waiting for your decision. No auto-hide: silence means no.
        setVisible(true)
        c.setBusy(true)
        setHighlight(null)
        c.setState('talk', true)
        showBubble({ mode: 'confirm', text: cmd.text, confirmId: cmd.confirmId })
        updatePlacement()
        break
      case 'clear':
        dismiss(true)
        break
    }
  }, [autoHide, dismiss, updatePlacement])

  const handleRef = useRef(handle)
  handleRef.current = handle

  useEffect(() => {
    api.onConfig((next) => setCfg(next))
    api.onCommand((cmd) => void handleRef.current(cmd))
    api.onHud(setHud)
    api.ready()
  }, [])

  // ----- create / update the controller when config changes ---------------
  useEffect(() => {
    if (!cfg?.pet || !rootRef.current || !flipRef.current || !spriteRef.current || !motionRef.current) return
    const area = () => cfgRef.current!.workArea
    if (!ctl.current) {
      const c = new PetController(rootRef.current, flipRef.current, spriteRef.current, motionRef.current, cfg.pet, cfg.settings, area)
      c.onRest = (x, y) => {
        api.petMoved(x, y)
        updatePlacement()
      }
      c.animator.onEnd = (name) => {
        if (name === 'talk' || name === 'wave') c.setState('idle')
      }
      ctl.current = c
      const start = c.startPosition()
      const ps = pendingShow.current
      c.place(ps?.x ?? start.x, ps?.y ?? start.y)
      c.rest()
      pendingShow.current = null
      updatePlacement()
    } else {
      ctl.current.setPet(cfg.pet)
      ctl.current.setSettings(cfg.settings)
    }
  }, [cfg, updatePlacement])

  useEffect(() => () => ctl.current?.destroy(), [])

  // Errors in settings or pet files are shown by Little Guy himself.
  useEffect(() => {
    const msg = cfg?.settingsError || cfg?.petError
    if (msg && visible) showBubble({ mode: 'say', text: msg, mood: 'confused' })
  }, [cfg?.settingsError, cfg?.petError, visible])

  // ----- click-through: only grab the mouse over interactive things --------
  useEffect(() => {
    let last = false
    const set = (v: boolean) => {
      if (v === last) return
      last = v
      api.setInteractive(v)
      setInteractiveState(v)
    }
    const onMove = (e: MouseEvent) => {
      if (drag.current) return
      const el = document.elementFromPoint(e.clientX, e.clientY)
      set(!!el?.closest('[data-interactive]'))
    }
    const onLeave = () => !drag.current && set(false)
    window.addEventListener('mousemove', onMove)
    document.addEventListener('mouseleave', onLeave)
    return () => {
      window.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseleave', onLeave)
    }
  }, [])

  // ----- pointer interaction on the pet -----------------------------------
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    const c = ctl.current
    if (!c || e.button !== 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    c.cancelMove()
    drag.current = { dx: e.clientX - c.x, dy: e.clientY - c.y, startX: e.clientX, startY: e.clientY, moved: false }
  }

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const c = ctl.current
    const d = drag.current
    if (!c || !d) return
    if (!d.moved && Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < 5) return
    if (!d.moved) {
      d.moved = true
      // Moving him out of the way keeps the conversation, bubble and highlight.
      if (homeTimer.current) window.clearTimeout(homeTimer.current)
      homeTimer.current = null
      c.setState('drag')
    }
    const conf = cfgRef.current!
    const x = Math.max(0, Math.min(conf.width - c.pet.width, e.clientX - d.dx))
    const y = Math.max(0, Math.min(conf.height - c.pet.height, e.clientY - d.dy))
    c.face(e.movementX < -1 ? -1 : e.movementX > 1 ? 1 : c.facing)
    c.place(x, y)
    if (bubble) updatePlacement() // keep the bubble on screen while you drag
  }

  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    const c = ctl.current
    const d = drag.current
    drag.current = null
    if (!c || !d) return
    e.currentTarget.releasePointerCapture(e.pointerId)
    if (d.moved) {
      c.home = null
      if (bubble) {
        // Mid-conversation: stay exactly where you dropped him, bubble and all.
        c.setState('idle')
        updatePlacement()
        return
      }
      void c.fall().then(() => {
        c.home = { x: c.x, y: c.y }
        updatePlacement()
      })
      return
    }
    // A plain click opens the chat, or closes it. It never replaces an answer,
    // lesson step or question that's showing; use Reply, Finish or X for those.
    if (bubble?.mode === 'chat') dismiss(false)
    else if (!bubble) void handleRef.current({ kind: 'openChat' })
  }

  const onContextMenu = (e: ReactMouseEvent) => {
    e.preventDefault()
    api.contextMenu()
  }

  const hudLines = useMemo(
    () => (settings?.debug.showHud ? [`interactive: ${interactive}`, `display: ${cfg?.displayId}`] : []),
    [settings?.debug.showHud, interactive, cfg?.displayId]
  )

  if (!cfg) return null
  const s = cfg.settings

  return (
    <div className="stage" style={themeVars(s)}>
      {highlight && s.highlight.enabled && <Highlight rect={highlight} padding={s.highlight.padding} style={s.highlight.style} />}

      <div ref={rootRef} className="pet-root" style={{ visibility: visible && cfg.pet ? 'visible' : 'hidden' }}>
        <div ref={flipRef} className="pet-flip">
          <div ref={motionRef} className="pet-motion">
            <div
              ref={spriteRef}
              className="pet-sprite"
              data-interactive
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onContextMenu={onContextMenu}
              onMouseEnter={() => ctl.current?.touch()}
              title="Click to ask. Drag to move. Right-click for more."
            />
          </div>
        </div>
        {bubble && visible && (
          <Bubble
            bubble={bubble}
            placement={placement}
            placeholder={s.personality.placeholder}
            typewriter={s.bubble.typewriter}
            charsPerSecond={s.bubble.typewriterCharsPerSecond}
            onAsk={(text) => {
              showBubble({ mode: 'status', text: pick(s.personality.searching, '...') })
              ctl.current?.setState('think')
              api.ask(text)
            }}
            onClose={() => dismiss(true)}
            onNext={() => api.tutorialNext()}
            onBack={() => api.tutorialBack()}
            onStop={() => {
              api.stop()
              dismiss(true)
            }}
            onConfirm={(approved) => {
              if (bubble.confirmId) api.confirmReply(bubble.confirmId, approved)
              showBubble({ mode: 'status', text: approved ? 'On it...' : 'Okay, I won\'t.' })
              ctl.current?.setState('think')
            }}
            onLink={(url) => api.openLink(url)}
            inConversation={inConversation}
            onReply={() => void handleRef.current({ kind: 'openChat' })}
            onNewTopic={() => {
              api.resetConversation()
              setInConversation(false)
              showBubble({ mode: 'chat', text: 'Fresh start! What do you need?' })
            }}
            onTyped={() => {
              const c = ctl.current
              if (c && c.state === 'talk') window.setTimeout(() => c.state === 'talk' && c.setState('idle'), 400)
            }}
          />
        )}
      </div>

      {s.debug.showHud && <Hud info={hud} lines={hudLines} />}
    </div>
  )
}
