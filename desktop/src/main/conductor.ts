// Turns user actions into agent requests, and agent replies into what
// Little Guy does on screen. This is the place to change the *flow*
// (what happens when), while the renderer decides how it looks.

import { screen } from 'electron'
import { pick, type Settings } from '../shared/settings'
import type {
  AgentRequestType,
  Bounds,
  ConfirmEvent,
  ResultEvent,
  StatusEvent,
  TerminalEvent,
  TutorialSummary
} from '../shared/protocol'
import type { AgentBridge } from './agentBridge'
import { displayForDip, targetToDip, toOverlayLocal, type DisplayLike } from './coords'
import { log } from './log'
import type { OverlayManager } from './overlays'

export class Conductor {
  private activeId: string | null = null
  /** Request watching for your click on the highlighted control. */
  private watchId: string | null = null
  private advanceTimer: NodeJS.Timeout | null = null
  tutorials: TutorialSummary[] = []
  inTutorial = false
  private lastEvent = ''

  constructor(
    private agent: AgentBridge,
    private overlays: OverlayManager,
    private getSettings: () => Settings
  ) {
    agent.on('event', (ev: StatusEvent | ConfirmEvent | TerminalEvent) => {
      if (ev.id !== this.activeId) return
      if (ev.type === 'status') this.onStatus(ev)
      if (ev.type === 'confirm') {
        log('confirm', ev.text)
        this.overlays.toPet({ kind: 'confirm', confirmId: ev.confirmId, text: ev.text })
      }
      this.lastEvent = ev.type === 'status' ? `status:${ev.state}` : ev.type
      this.pushHud()
    })
    agent.on('state', () => this.pushHud())
  }

  private get p() {
    return this.getSettings().personality
  }

  pushHud(): void {
    const a = this.agent
    const agentText = a.ready ? `${a.ready.adapter} | dpi ${a.ready.dpi} | ai ${a.ready.ai}` : a.state
    this.overlays.hud({ agent: agentText, lastEvent: this.lastEvent })
  }

  // ----- user actions ------------------------------------------------------
  ask(text: string): void {
    void this.run('ask', { text })
  }

  startTutorial(id: string): void {
    this.inTutorial = true
    void this.run('tutorial.start', { tutorial: id })
  }

  tutorialNext(): void {
    if (this.inTutorial) void this.run('tutorial.next')
  }

  tutorialBack(): void {
    if (this.inTutorial) void this.run('tutorial.back')
  }

  stop(): void {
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

  confirmReply(confirmId: string, approved: boolean): void {
    log('confirm', `${confirmId}: ${approved ? 'allowed' : 'declined'}`)
    this.agent.notify({ type: 'confirm.reply', confirmId, approved })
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
    this.overlays.toPet({ kind: 'status', state: ev.state, text: ev.text ?? pick(lines, '...') })
  }

  private onTerminal(ev: TerminalEvent): void {
    if (ev.type === 'cancelled') return
    if (ev.type === 'error') {
      if (ev.reason === 'no_tutorial') this.inTutorial = false
      const lead = ev.reason === 'not_found' ? pick(this.p.notFound, '') : ''
      const text = lead && !ev.message.startsWith(lead) ? `${lead} ${ev.message}` : ev.message
      this.overlays.toPet({ kind: 'say', text, mood: 'confused', sticky: this.inTutorial })
      return
    }
    this.onResult(ev)
  }

  private onResult(ev: ResultEvent): void {
    const tutorial = ev.tutorial
    if (tutorial) this.inTutorial = !tutorial.finished // AI lessons start from a plain question

    if (ev.action === 'say') {
      const mood = tutorial?.finished ? 'happy' : 'normal'
      const text = tutorial?.finished ? `${pick(this.p.done, '')} ${ev.text ?? ''}`.trim() : ev.text ?? ''
      const sticky = ev.answer === true || (!!tutorial && !tutorial.finished)
      this.overlays.toPet({ kind: 'say', text, mood, tutorial, sticky, answer: ev.answer === true })
      return
    }
    if (ev.action !== 'point_at' || !ev.target) return

    const displays: DisplayLike[] = screen.getAllDisplays()
    const dip = targetToDip(ev.target, {
      platform: process.platform,
      screenToDipRect: process.platform === 'win32' ? (r) => screen.screenToDipRect(null, r) : undefined,
      displays,
      primaryId: screen.getPrimaryDisplay().id
    })
    const display = displayForDip(dip, displays)
    this.overlays.movePetTo(display.id)
    const local = toOverlayLocal(dip, display)
    const guess = ev.note === 'guess'
    log('point', `${ev.target.label} [${ev.target.source}] physical`, ev.target.bounds, '-> dip', dip)
    this.overlays.toPet({
      kind: 'point',
      target: local,
      label: ev.target.label,
      instruction: ev.instruction ?? `Click ${ev.target.label}.`,
      lead: tutorial ? undefined : guess ? pick(this.p.guess, '') : pick(this.p.found, ''),
      tutorial,
      guess
    })
    // In a lesson, clicking the highlighted control moves on. Outside lessons the
    // bubble just stays until you close it.
    if (tutorial && !tutorial.finished) this.startWatch(ev.target.bounds, ev.target.units, true)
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
