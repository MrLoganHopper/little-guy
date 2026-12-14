// Voice: hold L, talk, let go; or say his name ("Little Guy, where is...").
// This is the one place that knows the whole voice flow. The decisions live
// in the pure reducer (shared/voice.ts); this file turns its effects into
// real things: agent requests, overlay commands, timers, and finally
// Conductor.ask().
//
//   key helper (keyhook.ts) ─ptt_down/up/cancel─▶ VoiceController ─▶ reducer
//   agent voice_wake (he heard his name)        ─▶ VoiceController ─▶ reducer
//   agent voice.listen      ─started/level/partial/result─▶ VoiceController
//   VoiceController ─lg:voice─▶ the overlay showing the panel
//   VoiceController ─ask(text, {source: 'voice'})─▶ Conductor (same as typing)
//
// Flow and states: specs/v3-voice-interaction/STATE_MACHINE.md.

import { screen, shell, systemPreferences } from 'electron'
import type { BubbleAction, VoiceActionId, VoiceOnboarding } from '../shared/ipc'
import type { TerminalEvent, VoiceEvent, VoiceWakeEvent } from '../shared/protocol'
import { pick, type Settings } from '../shared/settings'
import {
  initialVoiceState,
  reduce,
  voiceParams,
  type HeadingKey,
  type Preflight,
  type TimerName,
  type VoiceEffect,
  type VoiceErrorKind,
  type VoiceInput,
  type VoiceState
} from '../shared/voice'
import type { AgentBridge } from './agentBridge'
import type { AppStateStore } from './appState'
import type { Conductor } from './conductor'
import { displayForDip, rectToDip, screenDeps } from './coords'
import type { KeyHookBridge, KeyHookEvent } from './keyhook'
import { log } from './log'
import type { OverlayManager } from './overlays'

export class VoiceController {
  private state: VoiceState = initialVoiceState(false)
  private timers = new Map<TimerName, NodeJS.Timeout>()
  private listenId: string | null = null
  private engineStatus = 'off (starting)'
  private lastApp = ''
  /** Listen for my name: what the agent last reported, why it's paused here, what we last sent. */
  private wakeStatus = 'off'
  private wakePauses = new Set<string>()
  private wakeSent = ''
  private wakeAskTimer: NodeJS.Timeout | null = null
  private wakeAsked = false

  constructor(
    private agent: AgentBridge,
    private conductor: Conductor,
    private overlays: OverlayManager,
    private keyHook: KeyHookBridge,
    private appState: AppStateStore,
    private getSettings: () => Settings
  ) {
    keyHook.on('event', (ev: KeyHookEvent) => this.onKey(ev))
    keyHook.on('state', () => this.refreshAvailability())
    agent.on('voiceStatus', (status: string) => {
      this.engineStatus = status
      this.refreshAvailability()
    })
    agent.on('state', (state: string) => {
      if (state === 'ready') this.wakeSent = '' // a restarted agent starts with the name listener off
      this.refreshAvailability()
    })
    agent.on('event', (ev: VoiceEvent | TerminalEvent) => {
      if (ev.type === 'voice' && ev.id === this.listenId) this.onVoiceEvent(ev)
    })
    agent.on('voiceWake', (ev: VoiceWakeEvent) => this.onWake(ev))
    agent.on('wakeStatus', (status: string) => {
      this.wakeStatus = status
      conductor.pushHud()
    })
    // While a permission question (Allow / Don't allow) is up, L types normally and
    // he stops listening for his name (SPEC D-14).
    conductor.onConfirmChange = (open) => {
      if (open) keyHook.pause('confirm')
      else keyHook.resume('confirm')
      this.setWakePause('confirm', open)
    }
    // After answering a spoken question, listen a few seconds for a follow-up (no name needed).
    conductor.onAnswered = (byVoice) => {
      const secs = this.s.voice.wake.followUpSeconds
      if (byVoice && secs > 0 && this.wakeWanted()) agent.notify({ type: 'voice.followup', seconds: secs })
    }
  }

  private get s(): Settings {
    return this.getSettings()
  }

  /** Text for the HUD. */
  describe(): string {
    if (!this.s.voice.enabled) return 'off (disabled in settings)'
    const name = ` | name: ${this.wakeWanted() ? this.wakeStatus : this.wakeOffReason()}`
    if (this.keyHook.state !== 'ready') return `off (key helper: ${this.keyHook.lastError || this.keyHook.state})${name}`
    return this.engineStatus + name
  }

  /** What the renderers need for the hint and the chat tip. */
  onboarding(): VoiceOnboarding {
    const v = this.appState.voice
    return {
      discovered: v.discovered,
      hintsShown: v.hintsShown,
      captionShown: v.captionShown,
      available: this.s.voice.enabled && this.keyHook.state === 'ready' && !this.engineStatus.startsWith('off')
    }
  }

  refreshAvailability(): void {
    // Saying his name works without the key helper; holding L needs it.
    const available = this.s.voice.enabled && (this.keyHook.state === 'ready' || this.wakeWanted())
    this.dispatch({ type: 'AVAILABILITY', available })
    this.overlays.setVoiceOnboarding(this.onboarding())
    this.syncWake()
    this.maybeAskWake()
  }

  // ----- listen for my name ---------------------------------------------------
  /** Should the agent be listening for the name right now? */
  private wakeWanted(): boolean {
    const v = this.s.voice
    return v.enabled && v.wake.enabled && this.appState.voice.wakeConsent === 'yes' && this.wakePauses.size === 0
  }

  private wakeOffReason(): string {
    const v = this.s.voice
    if (!v.wake.enabled) return 'off (settings)'
    const consent = this.appState.voice.wakeConsent
    if (consent !== 'yes') return consent === 'no' ? 'off (you said no)' : 'off (not asked yet)'
    if (this.wakePauses.size) return `paused (${[...this.wakePauses].join(', ')})`
    return 'off'
  }

  /** Tell the agent to start or stop listening for the name (only when that changes). */
  private syncWake(): void {
    if (this.agent.state !== 'ready') return
    const msg = { type: 'voice.wake', on: this.wakeWanted(), words: this.s.voice.wake.words }
    const key = JSON.stringify(msg)
    if (key === this.wakeSent) return
    this.wakeSent = key
    log('voice', `listen for my name: ${msg.on ? 'on' : this.wakeOffReason()}`)
    this.agent.notify(msg)
  }

  /** Full screen, remote desktop, lock screen, a permission question: stop listening for a while. */
  setWakePause(reason: string, on: boolean): void {
    const had = this.wakePauses.has(reason)
    if (on === had) return
    if (on) this.wakePauses.add(reason)
    else this.wakePauses.delete(reason)
    this.refreshAvailability()
  }

  /** Right-click menu > Listen for my name. */
  get wakeListening(): boolean {
    return this.appState.voice.wakeConsent === 'yes'
  }

  setWakeListening(on: boolean): void {
    this.appState.setWakeConsent(on ? 'yes' : 'no')
    const p = this.s.personality
    if (on && !(this.s.voice.enabled && this.s.voice.wake.enabled)) {
      this.overlays.toPet({
        kind: 'say',
        mood: 'confused',
        sticky: true,
        text: 'Listening for my name is turned off in settings.jsonc ("voice" > "wake" > "enabled").'
      })
    } else {
      this.overlays.toPet({ kind: 'say', mood: 'normal', text: on ? pick(p.wakeOn, 'Okay!') : pick(p.wakeOff, 'Okay.') })
    }
    this.refreshAvailability()
  }

  /** Ask once, before the microphone stays on (it shows in the Windows taskbar). */
  private maybeAskWake(): void {
    const v = this.s.voice
    if (this.wakeAsked || this.wakeAskTimer) return
    if (!v.enabled || !v.wake.enabled || this.appState.voice.wakeConsent !== 'unasked') return
    if (this.agent.state !== 'ready' || this.engineStatus.startsWith('off')) return
    this.wakeAskTimer = setTimeout(() => {
      this.wakeAskTimer = null
      if (this.state.phase !== 'idle' && this.state.phase !== 'off') return this.maybeAskWake() // try again later
      if (this.appState.voice.wakeConsent !== 'unasked') return
      this.wakeAsked = true
      log('voice', 'asking whether to listen for my name')
      this.overlays.toPet({
        kind: 'say',
        mood: 'happy',
        sticky: true,
        text: this.s.personality.wakeAsk,
        actions: [
          { id: 'wakeNo', label: 'No thanks' },
          { id: 'wakeYes', label: 'Yes, listen for my name', primary: true }
        ]
      })
    }, 5000)
  }

  private onWake(ev: VoiceWakeEvent): void {
    if (!this.wakeWanted()) return
    if (this.state.phase !== 'idle') {
      log('voice', 'heard my name, but already busy listening')
      return
    }
    const preflight = this.preflight()
    log('voice', `heard ${ev.follow ? 'a follow-up' : `my name ("${ev.word}")`}${ev.bare ? ', waiting for the question' : ''}${preflight === 'ok' ? '' : `, can't listen: ${preflight}`}`)
    this.lastApp = ''
    this.dispatch({
      type: 'WAKE',
      now: Date.now(),
      displayId: this.overlays.petDisplayId ?? screen.getPrimaryDisplay().id,
      preflight,
      bare: ev.bare,
      follow: ev.follow
    })
  }

  /** Ctrl+Shift+X, lock screen, display removed, renderer crash: drop the session. */
  stop(): void {
    this.dispatch({ type: 'STOP' })
  }

  /** Optional toggle hotkey (hotkeys.voiceToggle): press to start, press again to send. */
  toggle(): void {
    if (this.state.phase === 'idle') this.onKey({ type: 'ptt_down', t: Date.now(), ctx: { typing: false, fgRect: null, fgProcess: '' } })
    else if (this.state.phase === 'opening' || this.state.phase === 'listening') this.onKey({ type: 'ptt_up', t: Date.now() })
  }

  // ----- inputs ---------------------------------------------------------------
  private onKey(ev: KeyHookEvent): void {
    if (ev.type === 'ptt_down') {
      this.lastApp = ev.ctx.fgProcess
      const preflight = this.preflight()
      log('voice', `push-to-talk pressed${ev.ctx.typing ? ' (in a text box)' : ''}${preflight === 'ok' ? '' : `, can't listen: ${preflight} (${this.describe()})`}`)
      this.dispatch({
        type: 'KEY_DOWN',
        now: Date.now(),
        typing: ev.ctx.typing,
        displayId: this.pickDisplay(ev.ctx.fgRect),
        preflight
      })
    } else if (ev.type === 'ptt_up') {
      log('voice', 'push-to-talk released')
      this.dispatch({ type: 'KEY_UP', now: Date.now() })
    } else if (ev.type === 'ptt_cancel') {
      log('voice', `cancelled by the key helper (${ev.reason})`)
      this.dispatch({ type: 'KEY_CANCEL', reason: ev.reason })
    } else if (ev.type === 'ctx') {
      this.setWakePause('full screen or remote app', ev.blocked)
    }
  }

  private preflight(): Preflight {
    if (this.agent.state !== 'ready') return 'agentDown'
    if (process.platform === 'win32' || process.platform === 'darwin') {
      try {
        if (systemPreferences.getMediaAccessStatus('microphone') === 'denied') return 'micDenied'
      } catch {
        /* not available on this platform: the agent will report mic problems itself */
      }
    }
    if (this.engineStatus.startsWith('off')) return 'voiceOff'
    return 'ok'
  }

  /** The monitor with the app you're using (SPEC D-15), else Little Guy's monitor. */
  private pickDisplay(fgRect: { x: number; y: number; width: number; height: number } | null): number {
    const fallback = this.overlays.petDisplayId ?? screen.getPrimaryDisplay().id
    if (!fgRect || fgRect.width <= 0 || fgRect.height <= 0) return fallback
    try {
      const deps = screenDeps(screen)
      const display = displayForDip(rectToDip(fgRect, 'physical_px', deps), deps.displays)
      return this.overlays.hasDisplay(display.id) ? display.id : fallback
    } catch {
      return fallback
    }
  }

  private onVoiceEvent(ev: VoiceEvent): void {
    if (ev.event === 'started') {
      log('voice', `listening (${ev.engine}${ev.cloud ? ', cloud' : ''})`)
      this.dispatch({ type: 'AGENT_STARTED', streaming: ev.streaming })
    } else if (ev.event === 'partial') {
      this.dispatch({ type: 'AGENT_PARTIAL', stable: ev.stable, tail: ev.tail })
    } else if (ev.event === 'level') {
      // Loudness goes straight to the waveform; the reducer doesn't need it.
      const st = this.state
      if (st.panelOpen && st.displayId !== null) {
        this.overlays.sendVoice(st.displayId, { kind: 'level', sid: st.sid, rms: ev.rms, peak: ev.peak })
      }
    }
  }

  private dispatch(input: VoiceInput): void {
    const before = this.state
    const step = reduce(before, input, voiceParams(this.s.voice.maxSeconds))
    this.state = step.state
    if (before.phase !== step.state.phase) log('voice', `${before.phase} -> ${step.state.phase} (${input.type})`)
    // Hands-free has no key to let go of: Esc cancels it instead.
    if (before.handsFree !== step.state.handsFree) this.keyHook.armEsc(step.state.handsFree)
    for (const effect of step.effects) this.run(effect)
  }

  // ----- effects --------------------------------------------------------------
  private run(e: VoiceEffect): void {
    const st = this.state
    const p = this.s.personality
    switch (e.type) {
      case 'openPanel':
        if (e.displayId !== this.overlays.petDisplayId) this.overlays.movePetTo(e.displayId)
        this.overlays.sendVoice(e.displayId, { kind: 'open', sid: st.sid, heading: this.headingText(e.heading), cloud: this.engineStatus.startsWith('openai') })
        break
      case 'startListen':
        this.startListen(e.handsFree)
        break
      case 'stopListen':
        if (this.listenId) this.agent.notify({ type: 'voice.stop', target: this.listenId })
        break
      case 'cancelListen':
        if (this.listenId) {
          const id = this.listenId
          this.listenId = null
          this.agent.cancel(id)
        }
        break
      case 'micLive':
        this.toPanel({ kind: 'micLive', sid: st.sid, streaming: e.streaming, waiting: pick(p.listeningNoPartials, "I'm all ears...") })
        break
      case 'text':
        this.toPanel({ kind: 'text', sid: st.sid, stable: e.stable, tail: e.tail, final: e.final })
        break
      case 'heading':
        this.toPanel({ kind: 'heading', sid: st.sid, text: this.headingText(e.key) })
        break
      case 'closePanel': {
        const sid = st.sid
        const displayId = st.displayId
        const close = () => {
          if (displayId !== null) this.overlays.sendVoice(displayId, { kind: 'close', sid, outcome: e.outcome })
        }
        if (e.delayMs) setTimeout(close, e.delayMs)
        else close()
        break
      }
      case 'pendingStatus':
        this.overlays.toPet({
          kind: 'status',
          state: 'thinking',
          text: pick(p.gotIt, 'Got it...'),
          asked: e.text || undefined,
          voice: e.text ? { transcript: e.text } : undefined
        })
        break
      case 'clearBubble':
        this.overlays.toPet({ kind: 'clear' })
        break
      case 'submit':
        log('voice', `submitting ${e.text.length} chars`)
        // Same first bubble as a typed question ("You asked: ..."), with Edit.
        this.overlays.toPet({
          kind: 'status',
          state: 'searching',
          text: pick(p.searching, '...'),
          asked: e.text,
          voice: { transcript: e.text }
        })
        this.conductor.ask(e.text, undefined, { source: 'voice' })
        break
      case 'markDiscovered':
        if (this.appState.markVoiceDiscovered()) this.overlays.setVoiceOnboarding(this.onboarding())
        break
      case 'showError':
        this.showError(e.kind, e.partial)
        break
      case 'injectL':
        this.keyHook.injectL()
        break
      case 'startTimer': {
        this.clearTimer(e.name)
        const sid = st.sid
        this.timers.set(
          e.name,
          setTimeout(() => {
            this.timers.delete(e.name)
            if (this.state.sid === sid) this.dispatch({ type: 'TIMER', name: e.name })
          }, e.ms)
        )
        break
      }
      case 'clearTimers':
        for (const name of [...this.timers.keys()]) this.clearTimer(name)
        break
    }
  }

  private toPanel(cmd: Parameters<OverlayManager['sendVoice']>[1]): void {
    if (this.state.displayId !== null) this.overlays.sendVoice(this.state.displayId, cmd)
  }

  private clearTimer(name: TimerName): void {
    const t = this.timers.get(name)
    if (t) clearTimeout(t)
    this.timers.delete(name)
  }

  private headingText(key: HeadingKey): string {
    const p = this.s.personality
    const lists: Record<HeadingKey, string[]> = {
      listening: p.listening,
      wrappingUp: p.wrappingUp,
      gotIt: p.gotIt,
      cancelled: p.cancelled,
      wakeAck: p.wakeAck
    }
    return pick(lists[key], '...')
  }

  private startListen(handsFree: boolean): void {
    const v = this.s.voice
    const payload = handsFree
      ? { maxSeconds: v.maxSeconds, app: this.lastApp, wake: true, endpointMs: v.wake.endOfSpeechMs, waitMs: v.wake.waitAfterNameMs }
      : { maxSeconds: v.maxSeconds, app: this.lastApp }
    const { id, done } = this.agent.request('voice.listen', payload, 10000)
    this.listenId = id
    void done.then((ev) => {
      if (this.listenId !== id) return // cancelled or superseded
      this.listenId = null
      if (ev.type === 'cancelled') return
      if (ev.type === 'error') {
        log('voice', `listen failed: ${ev.reason}`)
        this.dispatch({ type: 'AGENT_ERROR', reason: ev.reason })
        return
      }
      const transcript = typeof ev.transcript === 'string' ? ev.transcript : ''
      log('voice', `heard ${transcript.length} chars (${String(ev.reason)}, speech ${String(ev.speechMs)} ms, ${String(ev.elapsedMs)} ms)`)
      this.dispatch({ type: 'AGENT_RESULT', transcript, reason: String(ev.reason ?? 'ok') })
    })
  }

  private showError(kind: VoiceErrorKind, partial?: string): void {
    const p = this.s.personality
    const typeInstead: BubbleAction = { id: 'typeInstead', label: 'Type instead' }
    let text = ''
    let actions: BubbleAction[] = []
    switch (kind) {
      case 'didntHear':
        this.overlays.toPet({ kind: 'say', mood: 'confused', text: pick(p.didntHear, "I didn't catch that.") })
        return
      case 'micDenied':
        text = pick(p.micDenied, "I can't hear you.")
        actions = [{ id: 'openMicSettings', label: 'Open settings', primary: true }, typeInstead]
        break
      case 'micMissing':
        text = pick(p.micMissing, "I can't find a microphone.")
        actions = [typeInstead]
        break
      case 'voiceOff':
        text = /loading|starting/.test(this.engineStatus)
          ? 'My ears are still waking up. Try again in a moment.'
          : pick(p.voiceOff, "Voice isn't set up yet.")
        actions = [typeInstead]
        break
      case 'agentDown':
        text = this.agent.state === 'unavailable' ? `My brain (Python) isn't running. ${this.agent.lastError}` : 'Still waking up, try again in a second.'
        break
      case 'sttFailed':
        if (partial) {
          this.overlays.toPet({
            kind: 'say',
            mood: 'confused',
            sticky: true,
            text: `I think you said: "${partial}"`,
            actionText: partial,
            actions: [
              { id: 'cancel', label: 'Cancel' },
              { id: 'edit', label: 'Edit' },
              { id: 'sendIt', label: 'Send it', primary: true }
            ]
          })
          return
        }
        text = pick(p.sttFailed, 'My ears glitched.')
        actions = [typeInstead]
        break
    }
    this.overlays.toPet({ kind: 'say', mood: 'confused', sticky: true, text, actions })
  }

  // ----- buttons on voice bubbles ---------------------------------------------
  action(id: VoiceActionId, text?: string): void {
    log('voice', `action: ${id}`)
    switch (id) {
      case 'openMicSettings':
        void shell.openExternal('ms-settings:privacy-microphone')
        break
      case 'typeInstead':
        this.overlays.focusPet()
        this.overlays.toPet({ kind: 'openChat' })
        break
      case 'sendIt':
        if (text && text.trim()) {
          this.conductor.ask(text.trim().slice(0, 2000), undefined, { source: 'voice' })
          if (this.appState.markVoiceDiscovered()) this.overlays.setVoiceOnboarding(this.onboarding())
        }
        break
      case 'edit':
        this.conductor.stop()
        this.overlays.focusPet()
        this.overlays.toPet({ kind: 'openChat', draft: text ?? '' })
        break
      case 'cancel':
        this.conductor.stop()
        break
      case 'wakeYes':
      case 'wakeNo':
        this.setWakeListening(id === 'wakeYes')
        break
    }
  }

  hintShown(withCaption: boolean): void {
    this.appState.recordHintShown(withCaption)
    this.overlays.setVoiceOnboarding(this.onboarding())
  }

  resetOnboarding(): void {
    this.appState.resetVoiceOnboarding()
    this.overlays.setVoiceOnboarding(this.onboarding())
  }
}
