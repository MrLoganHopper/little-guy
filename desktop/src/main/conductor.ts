// Turns user actions into agent requests, and agent replies into what
// Little Guy does on screen. This is the place to change the *flow*
// (what happens when), while the renderer decides how it looks.

import { screen } from 'electron'
import { firstRect, mapRects, normalizeDrawing } from '../shared/drawing'
import type { Rect } from '../shared/geometry'
import { pick, type Settings } from '../shared/settings'
import type {
  AgentRequestType,
  Bounds,
  ConfirmEvent,
  ResultEvent,
  TutorialInfo,
  SavedPermission,
  StatusEvent,
  TerminalEvent,
  TutorialSummary
} from '../shared/protocol'
import { entryFor } from '../shared/history'
import type { AgentBridge } from './agentBridge'
import { displayForDip, rectToDip, screenDeps, targetToDip, toOverlayLocal } from './coords'
import { appendHistory, prepareHistory } from './history'
import { log } from './log'
import type { OverlayManager } from './overlays'

export class Conductor {
  private activeId: string | null = null
  /** Request watching for your click on the highlighted control. */
  private watchId: string | null = null
  private advanceTimer: NodeJS.Timeout | null = null
  tutorials: TutorialSummary[] = []
  /** Saved "Always allow" decisions, for the Manage permissions menu. */
  permissions: SavedPermission[] = []
  inTutorial = false
  private lastEvent = ''
  /** The question being answered, shown as "You asked: ..." on his bubbles. */
  private asked: string | null = null
  /** The question whose final reply still has to go into history. */
  private pendingQuestion: string | null = null
  /** Conversation number in history; bumps on New topic and after a quiet spell. */
  private topic = prepareHistory() + 1
  private lastAskAt = 0
  /** The lesson step on screen, so Next knows whether it has a check. */
  private currentStep: TutorialInfo | null = null
  /** A step check is running. */
  private verifying = false
  /** Why the last check failed; shown with the step when it's pointed at again. */
  private pendingHint: string | null = null
  /** The question being answered was spoken (hold L), not typed. */
  private askedByVoice = false
  /** A permission question (Allow / Don't allow) is waiting for the user. */
  private confirmOpen = false
  /** VoiceController pauses push-to-talk while a permission question is up. */
  onConfirmChange: ((open: boolean) => void) | null = null
  /** Voice status for the debug HUD. */
  voiceDescribe: (() => string) | null = null
  /** An answer is on screen. `byVoice`: the question was spoken (VoiceController listens for a follow-up). */
  onAnswered: ((byVoice: boolean) => void) | null = null

  constructor(
    private agent: AgentBridge,
    private overlays: OverlayManager,
    private getSettings: () => Settings
  ) {
    agent.on('event', (ev: StatusEvent | ConfirmEvent | TerminalEvent) => {
      if (ev.id !== this.activeId) return
      if (ev.type === 'status') this.onStatus(ev)
      if (ev.type === 'confirm') {
        log('confirm', ev.text, ev.canRemember ? `(can remember ${ev.action})` : '')
        this.setConfirmOpen(true)
        this.overlays.toPet({
          kind: 'confirm',
          confirmId: ev.confirmId,
          text: ev.text,
          canRemember: ev.canRemember === true,
          suggestRemember: ev.suggestRemember === true
        })
      }
      this.lastEvent = ev.type === 'status' ? `status:${ev.state}` : ev.type
      this.pushHud()
    })
    agent.on('state', () => this.pushHud())
  }

  private setConfirmOpen(open: boolean): void {
    if (this.confirmOpen === open) return
    this.confirmOpen = open
    this.onConfirmChange?.(open)
  }

  private get p() {
    return this.getSettings().personality
  }

  pushHud(): void {
    const a = this.agent
    const voice = this.voiceDescribe ? ` | voice ${this.voiceDescribe()}` : ''
    const agentText = a.ready ? `${a.ready.adapter} | dpi ${a.ready.dpi} | ai ${a.ready.ai}${voice}` : a.state
    this.overlays.hud({ agent: agentText, lastEvent: this.lastEvent })
  }

  // ----- user actions ------------------------------------------------------
  /**
   * `focus`: the area the user circled, physical px (circle to ask).
   * `source: 'voice'`: the question was spoken; history records it and the
   * thinking bubble offers Edit next to Cancel.
   */
  ask(text: string, focus?: Rect, opts: { source?: 'typed' | 'voice' } = {}): void {
    const quietMs = this.getSettings().agent.assistant.memoryMinutes * 60_000
    if (this.lastAskAt && Date.now() - this.lastAskAt > quietMs) this.topic++ // Python forgot it too
    this.lastAskAt = Date.now()
    this.asked = text
    this.pendingQuestion = text
    this.askedByVoice = opts.source === 'voice'
    void this.run('ask', focus ? { text, focus: { bounds: focus } } : { text })
  }

  startTutorial(id: string): void {
    this.asked = null
    this.pendingQuestion = null
    this.inTutorial = true
    void this.run('tutorial.start', { tutorial: id })
  }

  /**
   * Next, or a click on the highlighted control. A step with a check is
   * confirmed first (Spec 5); a step without one moves on straight away.
   */
  tutorialNext(): void {
    if (!this.inTutorial) return
    const step = this.currentStep
    if (step?.hasCheck && !step.finished) void this.verifyStep(step)
    else void this.run('tutorial.next')
  }

  /** "Skip check": move on without waiting for (or after failing) the check. */
  skipCheck(): void {
    if (!this.inTutorial) return
    log('check', 'skipped by the user')
    this.verifying = false
    this.pendingHint = null
    void this.run('tutorial.next')
  }

  private async verifyStep(step: TutorialInfo): Promise<void> {
    this.stopWatch()
    if (this.activeId) this.agent.cancel(this.activeId)
    this.verifying = true
    this.overlays.toPet({ kind: 'status', state: 'looking', text: 'Checking that step...', tutorial: { ...step, checking: true } })
    const { id, done } = this.agent.request('tutorial.verify', {}, 20000)
    this.activeId = id
    const ev = await done
    if (this.activeId !== id) return
    this.activeId = null
    this.verifying = false
    if (ev.type === 'cancelled') return
    // Only a clear "not done" holds the lesson back; errors and timeouts move on.
    const passed = ev.type !== 'result' || ev.verified !== false
    log('check', `step ${step.index + 1}: ${passed ? 'passed' : 'not done'}`, ev.type === 'result' ? `(${ev.how}, ${ev.elapsedMs} ms)` : `(${ev.type})`)
    if (passed) {
      void this.run('tutorial.next')
      return
    }
    this.pendingHint = String((ev as ResultEvent).hint || "That step doesn't look done yet.")
    void this.run('tutorial.repeat')
  }

  tutorialBack(): void {
    if (this.inTutorial) void this.run('tutorial.back')
  }

  stop(): void {
    this.setConfirmOpen(false)
    this.askedByVoice = false
    this.asked = null
    this.pendingQuestion = null
    this.currentStep = null
    this.verifying = false
    this.pendingHint = null
    this.stopWatch()
    if (this.activeId) this.agent.cancel(this.activeId)
    this.activeId = null
    if (this.inTutorial) {
      this.inTutorial = false
      void this.agent.request('tutorial.stop').done
    }
    this.overlays.toPet({ kind: 'clear' })
  }

  pointAtCursor(): void {
    void this.run('debug.cursor')
  }

  /** Forget the conversation so the next question starts a new topic. */
  resetConversation(): void {
    this.topic++
    this.asked = null
    void this.agent.request('conversation.reset', {}, 10000).done
  }

  /** Opens the browser to sign in with ChatGPT (up to 5 minutes to finish). */
  signInChatGPT(): void {
    void this.run('chatgpt.signin', {}, 330000)
  }

  signOutChatGPT(): void {
    void this.run('chatgpt.signout')
  }

  testConnections(): void {
    void this.run('connections.status')
  }

  confirmReply(confirmId: string, approved: boolean, remember = false): void {
    this.setConfirmOpen(false)
    log('confirm', `${confirmId}: ${approved ? (remember ? 'always allowed' : 'allowed') : 'declined'}`)
    this.agent.notify({ type: 'confirm.reply', confirmId, approved, remember: approved && remember })
    if (approved && remember) setTimeout(() => void this.refreshPermissions(), 1500)
  }

  async refreshPermissions(): Promise<void> {
    const ev = await this.agent.request('permissions.list', {}, 10000).done
    if (ev.type === 'result' && Array.isArray(ev.permissions)) this.permissions = ev.permissions as SavedPermission[]
  }

  /** Manage permissions > an entry: ask again next time. */
  revokePermission(p: SavedPermission): void {
    void this.run('permissions.revoke', { connection: p.connection, action: p.action }).then(() => this.refreshPermissions())
  }

  async refreshTutorials(): Promise<void> {
    const ev = await this.agent.request('tutorial.list', {}, 10000).done
    if (ev.type === 'result' && Array.isArray(ev.tutorials)) {
      this.tutorials = ev.tutorials
      this.overlays.setTutorials(this.tutorials)
      const problems = ev.problems as Record<string, string> | undefined
      for (const [file, msg] of Object.entries(problems ?? {})) log('tutorials', `${file}: ${msg}`)
    }
  }

  async dumpElements(): Promise<void> {
    const ev = await this.agent.request('debug.elements', {}, 20000).done
    if (ev.type !== 'result') {
      log('debug', 'elements failed', ev)
      return
    }
    const els = (ev.elements as { name: string; role: string }[]) ?? []
    log('debug', `${ev.count} elements in ${ev.elapsedMs} ms from`, ev.window)
    for (const e of els.slice(0, 80)) log('debug', `  ${e.role.padEnd(22)} ${e.name}`)
    this.overlays.toPet({
      kind: 'say',
      mood: 'normal',
      text: `I can see ${ev.count} things in that window (took ${ev.elapsedMs} ms). The list is in logs/little-guy.log.`
    })
  }

  // ----- agent replies -----------------------------------------------------
  private async run(type: AgentRequestType, payload: Record<string, unknown> = {}, timeoutMs?: number): Promise<void> {
    this.stopWatch()
    if (this.activeId) this.agent.cancel(this.activeId)
    const { id, done } = this.agent.request(type, payload, timeoutMs)
    this.activeId = id
    const ev = await done
    if (this.activeId !== id) return
    this.activeId = null
    this.onTerminal(ev)
  }

  private onStatus(ev: StatusEvent): void {
    const lines = (this.p as unknown as Record<string, string[]>)[ev.state] ?? this.p.thinking
    const tutorial = this.inTutorial && this.currentStep ? { ...this.currentStep, checking: this.verifying } : undefined
    const voice = this.askedByVoice && this.asked ? { transcript: this.asked } : undefined
    this.overlays.toPet({ kind: 'status', state: ev.state, text: ev.text ?? pick(lines, '...'), asked: this.asked ?? undefined, tutorial, voice })
  }

  private onTerminal(ev: TerminalEvent): void {
    this.setConfirmOpen(false)
    const byVoice = this.askedByVoice
    if (this.pendingQuestion !== null) {
      const entry = entryFor(this.pendingQuestion, ev, this.topic, new Date(), this.askedByVoice ? 'voice' : undefined)
      if (entry) appendHistory(entry)
      if (ev.type !== 'cancelled') {
        this.pendingQuestion = null
        this.askedByVoice = false
      }
    }
    if (ev.type === 'cancelled') return
    if (ev.type === 'error') {
      if (ev.reason === 'no_tutorial') this.inTutorial = false
      const lead = ev.reason === 'not_found' ? pick(this.p.notFound, '') : ''
      const text = lead && !ev.message.startsWith(lead) ? `${lead} ${ev.message}` : ev.message
      this.overlays.toPet({ kind: 'say', text, mood: 'confused', sticky: this.inTutorial })
      return
    }
    this.onResult(ev)
    this.onAnswered?.(byVoice)
  }

  private onResult(ev: ResultEvent): void {
    let tutorial = ev.tutorial
    if (tutorial) this.inTutorial = !tutorial.finished // AI lessons start from a plain question
    this.currentStep = tutorial && !tutorial.finished ? tutorial : null
    // A failed check: show what still looks wrong with the step, and offer Skip check.
    const hint = tutorial && !tutorial.finished ? this.pendingHint : null
    this.pendingHint = null
    if (hint && tutorial) tutorial = { ...tutorial, checkFailed: true }

    if (ev.action === 'say') {
      const mood = tutorial?.finished ? 'happy' : hint ? 'confused' : 'normal'
      const base = tutorial?.finished ? `${pick(this.p.done, '')} ${ev.text ?? ''}`.trim() : ev.text ?? ''
      const text = hint ? `${hint}\n${base}` : base
      const sticky = ev.answer === true || (!!tutorial && !tutorial.finished)
      const asked = ev.answer === true ? this.asked ?? undefined : undefined
      this.overlays.toPet({ kind: 'say', text, mood, tutorial, sticky, answer: ev.answer === true, asked })
      return
    }
    if (ev.action === 'draw') {
      this.showDrawing(ev.drawing)
      return
    }
    if (ev.action !== 'point_at' || !ev.target) return

    const deps = screenDeps(screen)
    const dip = targetToDip(ev.target, deps)
    const display = displayForDip(dip, deps.displays)
    this.overlays.movePetTo(display.id)
    const local = toOverlayLocal(dip, display)
    const guess = ev.note === 'guess'
    log('point', `${ev.target.label} [${ev.target.source}] physical`, ev.target.bounds, '-> dip', dip)
    this.overlays.toPet({
      kind: 'point',
      target: local,
      label: ev.target.label,
      instruction: ev.instruction ?? `Click ${ev.target.label}.`,
      lead: hint ?? (tutorial ? undefined : guess ? pick(this.p.guess, '') : pick(this.p.found, '')),
      tutorial,
      guess,
      asked: !tutorial || tutorial.index === 0 ? this.asked ?? undefined : undefined
    })
    // In a lesson, clicking the highlighted control moves on. Outside lessons the
    // bubble just stays until you close it.
    if (tutorial && !tutorial.finished) this.startWatch(ev.target.bounds, ev.target.units, true)
  }

  /** Screen drawings: physical px -> the overlay of the monitor where the first mark is. */
  private showDrawing(raw: unknown): void {
    let drawing = normalizeDrawing(raw)
    if (!drawing) {
      this.overlays.toPet({ kind: 'say', mood: 'confused', text: pick(this.p.error, 'Oops.'), sticky: true })
      return
    }
    if (drawing.mode === 'screen') {
      const deps = screenDeps(screen)
      const units = drawing.units
      const dip = mapRects(drawing, (r) => rectToDip(r, units, deps))
      const first = firstRect(dip)
      const display = first ? displayForDip(first, deps.displays) : null
      if (display) {
        this.overlays.movePetTo(display.id)
        drawing = { ...mapRects(dip, (r) => toOverlayLocal(r, display)), units: 'dip' }
      }
    }
    const marks = drawing.beats.reduce((n, b) => n + (b.marks?.length ?? 0) + (b.nodes?.length ?? 0), 0)
    log('draw', `${drawing.mode} "${drawing.title}": ${drawing.beats.length} beats, ${marks} marks/nodes`)
    this.overlays.toPet({ kind: 'draw', drawing, asked: this.asked ?? undefined })
  }

  // ----- click-to-advance --------------------------------------------------------
  /**
   * After pointing, watch for your click on that control. In a lesson the
   * click moves to the next step (after a short pause so menus can open);
   * otherwise Little Guy just tidies up and walks home.
   */
  private startWatch(bounds: Bounds, units: string, inLesson: boolean): void {
    this.stopWatch()
    const b = this.getSettings().behavior
    if (!b.autoAdvance || units !== 'physical_px') return
    const { id, done } = this.agent.request('watch.click', { bounds, timeoutSeconds: 900 }, 910000)
    this.watchId = id
    void done.then((ev) => {
      if (this.watchId !== id) return
      this.watchId = null
      if (ev.type !== 'result' || ev.clicked !== true) return
      log('watch', `clicked the target${inLesson ? ', next step' : ''}`)
      this.advanceTimer = setTimeout(() => {
        this.advanceTimer = null
        if (inLesson && this.inTutorial) this.tutorialNext()
        else if (!inLesson) this.overlays.toPet({ kind: 'clear' })
      }, b.autoAdvanceDelayMs)
    })
  }

  private stopWatch(): void {
    if (this.advanceTimer) clearTimeout(this.advanceTimer)
    this.advanceTimer = null
    if (this.watchId) this.agent.cancel(this.watchId)
    this.watchId = null
  }
}
