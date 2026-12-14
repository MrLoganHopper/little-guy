// The overlay page: one per monitor. Holds the pet, its bubble, the
// target highlight and drawings, and reacts to commands from the main process.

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
import { boundsOfPoints, placeBoard, type BoardPlacement, type Drawing, type Pt } from '@shared/drawing'
import { canShowHint, nextHintDelay } from '@shared/hint'
import type { Rect } from '@shared/geometry'
import type { HudInfo, OverlayConfig, PetCommand } from '@shared/ipc'
import { pick, type Settings } from '@shared/settings'
import { Bubble, type BubbleState, type Placement } from './components/Bubble'
import { Highlight } from './components/Highlight'
import { Hud } from './components/Hud'
import { PetController } from './pet/PetController'
import { buildBoard, buildScreen, type BuiltBoard, type BuiltInk } from './draw/build'
import { ScreenInk, UserInk } from './draw/ScreenInk'
import { SketchPad } from './draw/SketchPad'
import { Whiteboard } from './draw/Whiteboard'
import { VoiceLayer, type VoiceLayerHandle, type VoiceOutcome } from './voice/VoiceLayer'

const api = window.littleGuy
let bubbleKey = 0

/** A drawing being narrated (or finished and still on screen). */
interface Show {
  drawing: Drawing
  screen: BuiltInk | null
  board: BuiltBoard | null
  place: BoardPlacement | null
  /** Beats up to this one are visible (-1: none yet). */
  beat: number
  playing: boolean
  instant: boolean
  /** Bumped on Replay so the ink re-mounts and animates again. */
  run: number
}

const wait = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms))

/** Points on a circle around a rect (for a tap instead of a drawn circle). */
function ringAround(r: Rect): Pt[] {
  const cx = r.x + r.width / 2
  const cy = r.y + r.height / 2
  return Array.from({ length: 33 }, (_, i) => {
    const a = (i / 32) * Math.PI * 2
    return { x: cx + Math.cos(a) * (r.width / 2), y: cy + Math.sin(a) * (r.height / 2) }
  })
}

function themeVars(s: Settings): CSSProperties {
  const t = s.theme
  return {
    '--font': t.font,
    '--font-size': `${t.fontSize}px`,
    '--bubble-bg': t.bubbleBackground,
    '--draw-font': s.draw.font,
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
  const [show, setShow] = useState<Show | null>(null)
  const [sketching, setSketching] = useState(false)
  const [userInk, setUserInk] = useState<Pt[] | null>(null)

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
  const showRef = useRef<Show | null>(null)
  const playToken = useRef(0)
  /** The area you circled, sent with your next question. */
  const focusRef = useRef<Rect | null>(null)
  /** The question a drawing answers, for "You asked: ..." on each beat. */
  const askedRef = useRef<string | undefined>(undefined)
  /** Push-to-talk panel (hold L). */
  const voiceRef = useRef<VoiceLayerHandle>(null)
  /** Onboarding hint: awake idle time counted so far, and hints shown this run. */
  const hintIdleMs = useRef(0)
  const hintsThisSession = useRef(0)
  showRef.current = show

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

  const stopDrawing = useCallback(() => {
    playToken.current++
    setShow(null)
  }, [])

  const dismiss = useCallback((goHome = true) => {
    clearTimers()
    setBubble(null)
    setHighlight(null)
    stopDrawing()
    setUserInk(null)
    setSketching(false)
    focusRef.current = null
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
  }, [updatePlacement, stopDrawing])

  const autoHide = useCallback((ms: number) => {
    if (hideTimer.current) window.clearTimeout(hideTimer.current)
    hideTimer.current = window.setTimeout(() => dismiss(true), ms)
  }, [dismiss])

  const showBubble = (b: Omit<BubbleState, 'key'>) => setBubble({ ...b, key: ++bubbleKey })

  // ----- drawings: walk to each beat's mark, draw it, say its line -----------
  const playDrawing = useCallback(async (drawing: Drawing, inkMs: number[]) => {
    const c = ctl.current
    const conf = cfgRef.current
    if (!c || !conf) return
    const d = conf.settings.draw
    const token = ++playToken.current
    const total = drawing.beats.length
    for (let i = 0; i < total; i++) {
      const beat = drawing.beats[i]
      const target = beat.marks?.[0]?.rect
      if (drawing.mode === 'screen' && target) {
        await c.pointAt(target) // false if you grabbed him on the way: carry on anyway
        if (token !== playToken.current) return
        updatePlacement('below')
      } else {
        c.setState('talk', true)
      }
      setShow((sh) => (sh ? { ...sh, beat: i } : sh))
      showBubble({ mode: 'draw', text: beat.say, asked: askedRef.current, draw: { title: drawing.title, index: i, total, done: false } })
      const last = i === total - 1
      await wait(Math.max(inkMs[i] ?? 0, beat.say.length * d.msPerChar) + (last ? 200 : d.beatPauseMs))
      if (token !== playToken.current) return
    }
    setShow((sh) => (sh ? { ...sh, playing: false } : sh))
    setBubble((b) => (b?.draw ? { ...b, draw: { ...b.draw, done: true } } : b))
    if (c.state === 'talk') c.setState('idle')
  }, [updatePlacement])

  const skipDrawing = () => {
    const sh = showRef.current
    if (!sh) return
    playToken.current++
    const total = sh.drawing.beats.length
    setShow({ ...sh, beat: total - 1, playing: false, instant: true })
    const all = sh.drawing.beats.map((b) => b.say).filter(Boolean).join(' ')
    showBubble({ mode: 'draw', text: all, answer: all.length > 140, asked: askedRef.current, draw: { title: sh.drawing.title, index: total - 1, total, done: true } })
  }

  const replayDrawing = () => {
    const sh = showRef.current
    if (!sh) return
    setShow({ ...sh, beat: -1, playing: true, instant: false, run: sh.run + 1 })
    void playDrawing(sh.drawing, (sh.screen ?? sh.board)?.beatInkMs ?? [])
  }

  // ----- circle to ask --------------------------------------------------------
  const finishSketch = async (points: Pt[]) => {
    setSketching(false)
    const c = ctl.current
    const conf = cfgRef.current
    const box = boundsOfPoints(points)
    if (!c || !conf || !box) return
    let rect = box
    let ink = points
    if (box.width < 16 && box.height < 16) {
      // A tap: ask about a small area around it.
      rect = { x: box.x + box.width / 2 - 40, y: box.y + box.height / 2 - 40, width: 80, height: 80 }
      ink = ringAround(rect)
    }
    setUserInk(ink)
    focusRef.current = rect
    c.setBusy(true)
    await c.pointAt(rect)
    if (focusRef.current !== rect) return
    showBubble({ mode: 'chat', text: 'What about this?', placeholder: 'Ask about what you circled...' })
    updatePlacement('below')
    api.focus()
  }

  const cancelSketch = useCallback(() => {
    setSketching(false)
    dismiss(false)
  }, [dismiss])

  // ----- push-to-talk ----------------------------------------------------------
  // Main says when; VoiceLayer draws the panel. Little Guy "becomes" the panel,
  // so his idle life pauses and his bubbles close while it's up.
  const onVoiceOpen = useCallback(() => {
    const c = ctl.current
    clearTimers()
    setVisible(true)
    setBubble(null)
    setHighlight(null)
    stopDrawing()
    setUserInk(null)
    setSketching(false)
    focusRef.current = null
    c?.setVoiceActive(true)
  }, [stopDrawing])

  const onVoiceClosed = useCallback((outcome: VoiceOutcome) => {
    const c = ctl.current
    if (!c) return
    c.setVoiceActive(false)
    // A fast answer may already have him walking or pointing: don't undo that.
    const untouched = !c.moving && (c.state === 'idle' || c.state === 'think' || c.state === 'hint')
    if (outcome === 'submit') {
      c.setBusy(true)
      if (untouched) c.setState('think') // the question is on its way: same as after typing
    } else if (untouched) {
      c.setState('idle')
    }
    updatePlacement()
  }, [updatePlacement])

  /** Little Guy turns into an L key and a microphone: "hold L to talk to me". */
  const playHint = useCallback(() => {
    const c = ctl.current
    const conf = cfgRef.current
    if (!c || !conf || voiceRef.current?.active) return
    const withCaption = !(conf.voiceOnboarding?.captionShown ?? false)
    c.touch()
    c.setState('hint', true)
    if (withCaption) {
      showBubble({ mode: 'say', text: pick(conf.settings.personality.voiceHint, 'Hold L to talk to me!') })
      updatePlacement()
      if (hideTimer.current) window.clearTimeout(hideTimer.current)
      hideTimer.current = window.setTimeout(() => {
        setBubble((b) => (b?.mode === 'say' ? null : b))
      }, 4000)
    }
    hintsThisSession.current += 1
    api.hintShown(withCaption)
  }, [updatePlacement])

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
      stopDrawing()
      setUserInk(null)
      setSketching(false)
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
        showBubble(
          cmd.draft
            ? { mode: 'chat', text: 'Fix it up, then press Enter.', draft: cmd.draft }
            : { mode: 'chat', text: pick(s.personality.greeting, 'Hi!') }
        )
        updatePlacement()
        api.focus()
        break
      case 'status':
        c.setBusy(true)
        setHighlight(null)
        if (!c.moving) c.setState('think')
        showBubble({ mode: 'status', text: cmd.text, asked: cmd.asked, tutorial: cmd.tutorial, voice: cmd.voice })
        break
      case 'point': {
        c.setBusy(true)
        setBubble(null)
        setHighlight(null)
        stopDrawing()
        const arrived = await c.pointAt(cmd.target)
        if (!arrived) return
        updatePlacement('below')
        if (s.highlight.enabled) setHighlight(cmd.target)
        const text = cmd.lead ? `${cmd.lead} ${cmd.instruction}` : cmd.instruction
        showBubble({ mode: 'point', text, tutorial: cmd.tutorial, guess: cmd.guess, asked: cmd.asked })
        // Stays up until you press Got it or X (or the lesson moves on).
        break
      }
      case 'say': {
        c.setBusy(!!cmd.tutorial)
        setHighlight(null)
        stopDrawing()
        const state = cmd.mood === 'happy' ? 'happy' : cmd.mood === 'confused' ? 'confused' : 'talk'
        c.setState(state, true)
        if (cmd.answer) setInConversation(true)
        showBubble({
          mode: 'say',
          text: cmd.text,
          tutorial: cmd.tutorial,
          mood: cmd.mood,
          answer: cmd.answer,
          asked: cmd.asked,
          actions: cmd.actions,
          actionText: cmd.actionText
        })
        updatePlacement()
        if (!cmd.sticky && !cmd.actions?.length && !(cmd.tutorial && !cmd.tutorial.finished)) autoHide(s.bubble.autoHideMs)
        break
      }
      case 'confirm':
        // Python is waiting for your decision. No auto-hide: silence means no.
        setVisible(true)
        c.setBusy(true)
        setHighlight(null)
        c.setState('talk', true)
        showBubble({
          mode: 'confirm',
          text: cmd.text,
          confirmId: cmd.confirmId,
          canRemember: cmd.canRemember,
          suggestRemember: cmd.suggestRemember
        })
        updatePlacement()
        break
      case 'draw': {
        setVisible(true)
        c.setBusy(true)
        setBubble(null)
        setHighlight(null)
        setInConversation(true)
        const drawing = cmd.drawing
        const screen = drawing.mode === 'screen' ? buildScreen(drawing, s, conf.workArea) : null
        const board = drawing.mode === 'board' ? buildBoard(drawing, s, { width: s.draw.boardWidth, height: conf.workArea.height * 0.7 - 46 }) : null
        const place = board
          ? placeBoard(board.layout, { x: c.x, y: c.y, width: c.pet.width, height: c.pet.height }, conf.workArea, s.draw.boardWidth, s.bubble.answerMaxWidth)
          : null
        if (place) c.face(place.x + 10 < c.x ? -1 : 1)
        askedRef.current = cmd.asked
        setShow({ drawing, screen, board, place, beat: -1, playing: true, instant: false, run: (showRef.current?.run ?? 0) + 1 })
        void playDrawing(drawing, (screen ?? board)?.beatInkMs ?? [])
        break
      }
      case 'sketch':
        // Circle to ask: the whole screen becomes a sketch pad until you let go.
        setVisible(true)
        setBubble(null)
        setHighlight(null)
        stopDrawing()
        setUserInk(null)
        focusRef.current = null
        setSketching(true)
        c.setState('wave', true)
        setInteractive(true, 'sketch')
        api.focus()
        break
      case 'hint':
        playHint()
        break
      case 'clear':
        dismiss(true)
        break
    }
  }, [autoHide, dismiss, updatePlacement, stopDrawing, playDrawing])

  const handleRef = useRef(handle)
  handleRef.current = handle

  useEffect(() => {
    api.onConfig((next) => setCfg(next))
    api.onCommand((cmd) => void handleRef.current(cmd))
    api.onVoice((cmd) => voiceRef.current?.command(cmd))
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
        if (name === 'talk' || name === 'wave' || name === 'hint') c.setState('idle')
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

  // ----- voice onboarding hint -----------------------------------------------------
  // Counts only time when Little Guy is visible, awake and idle with nothing
  // else going on; the schedule itself is in shared/hint.ts (SPEC FR-O1).
  const bubbleOpen = bubble !== null
  const bubbleOpenRef = useRef(bubbleOpen)
  bubbleOpenRef.current = bubbleOpen
  const visibleRef = useRef(visible)
  visibleRef.current = visible
  const playHintRef = useRef(playHint)
  playHintRef.current = playHint
  useEffect(() => {
    const id = window.setInterval(() => {
      const c = ctl.current
      const conf = cfgRef.current
      const ob = conf?.voiceOnboarding
      if (!c || !conf || !ob || !visibleRef.current) return
      const delay = nextHintDelay(
        { discovered: ob.discovered, available: ob.available, shownThisSession: hintsThisSession.current, shownEver: ob.hintsShown },
        conf.settings.voice.hint
      )
      if (delay === null) return
      const idle = canShowHint({
        state: c.state,
        busy: c.isBusy,
        moving: c.moving,
        bubbleOpen: bubbleOpenRef.current,
        dragging: drag.current !== null,
        voiceActive: voiceRef.current?.active ?? false,
        grounded: c.grounded
      })
      if (!idle) return
      hintIdleMs.current += 1000
      if (hintIdleMs.current >= delay) {
        hintIdleMs.current = 0
        playHintRef.current()
      }
    }, 1000)
    return () => window.clearInterval(id)
  }, [])

  // ----- click-through: only grab the mouse over interactive things --------
  // The overlay covers the whole screen. It catches the mouse only while the
  // cursor is over Little Guy, his bubble or a drawing card; everywhere else
  // clicks pass through to your apps. Besides mouse moves, we re-check when
  // things appear or disappear under a still cursor (e.g. after clicking
  // Allow), when the window loses focus, and on a slow safety timer, so the
  // overlay never keeps swallowing clicks.
  const interactiveRef = useRef(false)
  const lastPos = useRef<{ x: number; y: number; at: number } | null>(null)

  const setInteractive = useCallback((v: boolean, why: string) => {
    if (v === interactiveRef.current) return
    interactiveRef.current = v
    if (cfgRef.current?.settings.debug.logProtocol) console.debug(`[interactive] ${v} (${why})`)
    api.setInteractive(v)
    setInteractiveState(v)
  }, [])

  const sketchingRef = useRef(false)
  sketchingRef.current = sketching

  const recheckInteractive = useCallback((why: string) => {
    if (drag.current) return
    if (sketchingRef.current) {
      setInteractive(true, why) // the sketch pad covers the whole screen
      return
    }
    const p = lastPos.current
    if (!p) {
      setInteractive(false, why)
      return
    }
    const el = document.elementFromPoint(p.x, p.y)
    setInteractive(!!el?.closest('[data-interactive]'), why)
  }, [setInteractive])

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      lastPos.current = { x: e.clientX, y: e.clientY, at: Date.now() }
      if (drag.current) return
      recheckInteractive('move')
    }
    const onLeave = () => {
      lastPos.current = null
      if (!drag.current) setInteractive(false, 'leave')
    }
    const onBlur = () => {
      if (!drag.current && !sketchingRef.current) setInteractive(false, 'blur')
    }
    window.addEventListener('mousemove', onMove)
    document.addEventListener('mouseleave', onLeave)
    window.addEventListener('blur', onBlur)
    // Safety net: grabbing the mouse for 2 s with no movement and nothing
    // interactive under the last known cursor position means a stale grab.
    const safety = window.setInterval(() => {
      const p = lastPos.current
      if (!interactiveRef.current || drag.current) return
      if (!p || Date.now() - p.at > 2000) recheckInteractive('safety')
    }, 1000)
    return () => {
      window.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseleave', onLeave)
      window.removeEventListener('blur', onBlur)
      window.clearInterval(safety)
    }
  }, [recheckInteractive, setInteractive])

  // Something appeared or vanished under a cursor that isn't moving.
  useEffect(() => {
    const id = window.requestAnimationFrame(() => recheckInteractive('ui-change'))
    return () => window.cancelAnimationFrame(id)
  }, [bubble, show, sketching, visible, recheckInteractive])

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
      {userInk && <UserInk points={userInk} color={s.draw.sketchColor} width={cfg.width} height={cfg.height} />}
      {show?.screen && (
        <ScreenInk key={show.run} built={show.screen} beat={show.beat} instant={show.instant} font={s.draw.font} width={cfg.width} height={cfg.height} />
      )}
      {show?.board && show.place && (
        <Whiteboard
          key={show.run}
          title={show.drawing.title}
          built={show.board}
          placement={show.place}
          beat={show.beat}
          instant={show.instant}
          settings={s}
          onClose={() => dismiss(true)}
        />
      )}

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
            charsPerSecond={bubble.mode === 'draw' ? 1000 / Math.max(s.draw.msPerChar, 5) : s.bubble.typewriterCharsPerSecond}
            onAsk={(text) => {
              const focus = focusRef.current ?? undefined
              focusRef.current = null
              stopDrawing()
              if (!focus) setUserInk(null) // keep your circle up while he answers about it
              showBubble({ mode: 'status', text: pick(s.personality.searching, '...'), asked: text })
              ctl.current?.setState('think')
              api.ask(text, focus)
            }}
            onSkip={skipDrawing}
            onReplay={replayDrawing}
            onClose={() => dismiss(true)}
            onNext={() => api.tutorialNext()}
            onSkipCheck={() => api.skipCheck()}
            onBack={() => api.tutorialBack()}
            onStop={() => {
              api.stop()
              dismiss(true)
            }}
            onConfirm={(approved, remember) => {
              if (bubble.confirmId) api.confirmReply(bubble.confirmId, approved, remember)
              const text = !approved ? 'Okay, I won\'t.' : remember ? 'On it. I won\'t ask about this again.' : 'On it...'
              showBubble({ mode: 'status', text })
              ctl.current?.setState('think')
            }}
            onLink={(url) => api.openLink(url)}
            inConversation={inConversation}
            onReply={() => void handleRef.current({ kind: 'openChat' })}
            onHistory={() => {
              void api.historyList().then((history) => {
                showBubble({ mode: 'history', text: '', history })
                updatePlacement()
              })
            }}
            onNewTopic={() => {
              api.resetConversation()
              setInConversation(false)
              showBubble({ mode: 'chat', text: 'Fresh start! What do you need?' })
            }}
            onVoiceAction={(id, text) => api.voiceAction(id, text)}
            tip={
              s.voice.showTip && cfg.voiceOnboarding?.available && !cfg.voiceOnboarding.discovered ? s.personality.voiceTip : undefined
            }
            onTyped={() => {
              const c = ctl.current
              if (c && c.state === 'talk') window.setTimeout(() => c.state === 'talk' && c.setState('idle'), 400)
            }}
          />
        )}
      </div>

      <VoiceLayer
        ref={voiceRef}
        workArea={cfg.workArea}
        accent={s.theme.accent}
        paper={s.theme.bubbleBackground}
        petBox={() => ctl.current?.rect() ?? null}
        petSprite={() => spriteRef.current}
        onOpen={onVoiceOpen}
        onClosed={onVoiceClosed}
      />
      {sketching && <SketchPad color={s.draw.sketchColor} onDone={(p) => void finishSketch(p)} onCancel={cancelSketch} />}
      {s.debug.showHud && <Hud info={hud} lines={hudLines} />}
    </div>
  )
}
