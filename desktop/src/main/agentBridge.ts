// Starts the Python agent and speaks NDJSON with it over stdin/stdout.
//
// Guarantees for the rest of the app:
//   * every request() eventually produces exactly one terminal event
//     (result / error / cancelled), even if Python hangs or crashes;
//   * status events are forwarded as they arrive.

import { spawn, type ChildProcessWithoutNullStreams } from 'child_process'
import { EventEmitter } from 'events'
import { createInterface } from 'readline'
import {
  isTerminal,
  type AgentEvent,
  type AgentRequestType,
  type ReadyEvent,
  type TerminalEvent
} from '../shared/protocol'
import { log } from './log'
import { paths } from './paths'
import { pythonCandidates } from './python'

interface Pending {
  timer: NodeJS.Timeout
  timeoutMs: number
  resolve: (ev: TerminalEvent) => void
}

interface Candidate {
  cmd: string
  args: string[]
}

export type BridgeState = 'starting' | 'ready' | 'unavailable' | 'stopped'

export class AgentBridge extends EventEmitter {
  state: BridgeState = 'stopped'
  ready: ReadyEvent | null = null
  lastError = ''
  private proc: ChildProcessWithoutNullStreams | null = null
  private pending = new Map<string, Pending>()
  private seq = 0
  private crashes: number[] = []
  private stopping = false
  private configureMsg: Record<string, unknown> | null = null

  constructor(
    private opts: { python: string; timeoutMs: number; logProtocol: boolean }
  ) {
    super()
  }

  update(opts: Partial<AgentBridge['opts']>): void {
    this.opts = { ...this.opts, ...opts }
  }

  private candidates(): Candidate[] {
    return pythonCandidates(this.opts.python)
  }

  start(): void {
    this.stopping = false
    this.state = 'starting'
    this.emit('state', this.state)
    this.tryCandidate(this.candidates(), 0)
  }

  private tryCandidate(list: Candidate[], index: number): void {
    if (index >= list.length) {
      this.state = 'unavailable'
      this.lastError =
        'Could not start Python. Run setup.bat (or see README "Setup"), or set agent.python in settings.jsonc.'
      log('agent', this.lastError)
      this.emit('state', this.state)
      return
    }
    const { cmd, args } = list[index]
    log('agent', `starting: ${cmd} ${[...args, '-u', 'main.py'].join(' ')}`)
    const proc = spawn(cmd, [...args, '-u', 'main.py'], {
      cwd: paths.agent,
      env: {
        ...process.env,
        PYTHONUNBUFFERED: '1',
        PYTHONIOENCODING: 'utf-8',
        LITTLE_GUY_PARENT_PID: String(process.pid)
      },
      windowsHide: true
    })
    let started = false

    proc.on('error', (err: NodeJS.ErrnoException) => {
      if (!started && err.code === 'ENOENT') {
        this.tryCandidate(list, index + 1)
        return
      }
      log('agent', 'process error:', err.message)
    })
    proc.on('spawn', () => {
      started = true
      this.proc = proc
      createInterface({ input: proc.stdout }).on('line', (line) => this.onLine(line))
      createInterface({ input: proc.stderr }).on('line', (line) => log('python', line))
      if (this.configureMsg) this.write(this.configureMsg)
    })
    proc.on('exit', (code, signal) => {
      if (!started) return
      log('agent', `exited (code ${code}, signal ${signal})`)
      this.proc = null
      this.ready = null
      this.failAll('agent_exited', "My brain (Python) stopped. I'm restarting it...")
      if (this.stopping) {
        this.state = 'stopped'
        this.emit('state', this.state)
        return
      }
      const now = Date.now()
      this.crashes = this.crashes.filter((t) => now - t < 60000).concat(now)
      if (this.crashes.length > 3) {
        this.state = 'unavailable'
        this.lastError = 'Python keeps crashing. Check logs/little-guy.log.'
        this.emit('state', this.state)
        return
      }
      setTimeout(() => this.start(), 800)
    })
  }

  private onLine(line: string): void {
    let ev: AgentEvent
    try {
      ev = JSON.parse(line)
    } catch {
      log('agent', 'non-JSON on stdout (use stderr for logs):', line.slice(0, 200))
      return
    }
    // Loudness readings arrive ~31 times a second while you talk: keep them out of the log.
    if (this.opts.logProtocol && !(ev.type === 'voice' && ev.event === 'level')) log('agent<', line)
    if (ev.type === 'voice_status') {
      if (this.ready) this.ready = { ...this.ready, voice: ev.voice }
      log('agent', `voice: ${ev.voice}`)
      this.emit('voiceStatus', ev.voice)
      return
    }
    if (ev.type === 'voice_wake') {
      this.emit('voiceWake', ev)
      return
    }
    if (ev.type === 'voice_wake_status') {
      log('agent', `listen for my name: ${ev.status}`)
      this.emit('wakeStatus', ev.status)
      return
    }
    if (ev.type === 'ready') {
      this.ready = ev
      this.state = 'ready'
      log('agent', `ready: adapter=${ev.adapter} dpi=${ev.dpi} ai=${ev.ai} voice=${ev.voice ?? '?'} python=${ev.python}`)
      this.emit('state', this.state)
      this.emit('voiceStatus', ev.voice ?? 'off (agent too old)')
      return
    }
    if (isTerminal(ev)) {
      const p = this.pending.get(ev.id)
      if (!p) return // already timed out or cancelled
      clearTimeout(p.timer)
      this.pending.delete(ev.id)
      this.emit('event', ev)
      p.resolve(ev)
      return
    }
    // Any sign of life (status, a confirm question) restarts the inactivity timer,
    // so long tool chains and waiting for your click don't time out.
    const p = this.pending.get(ev.id)
    if (p) {
      clearTimeout(p.timer)
      p.timer = this.armTimer(ev.id, p.timeoutMs, p.resolve)
      this.emit('event', ev)
    }
  }

  private armTimer(id: string, ms: number, resolve: (ev: TerminalEvent) => void): NodeJS.Timeout {
    return setTimeout(() => {
      this.pending.delete(id)
      this.write({ type: 'cancel', target: id })
      const ev: TerminalEvent = { id, type: 'error', reason: 'timeout', message: 'That took too long, so I stopped.' }
      this.emit('event', ev)
      resolve(ev)
    }, ms)
  }

  /** Send a message that needs no reply (e.g. confirm.reply). */
  notify(msg: Record<string, unknown>): void {
    this.write(msg)
  }

  private write(msg: Record<string, unknown>): boolean {
    if (!this.proc) return false
    const line = JSON.stringify(msg)
    if (this.opts.logProtocol) log('agent>', line)
    this.proc.stdin.write(line + '\n')
    return true
  }

  configure(settings: Record<string, unknown>): void {
    this.configureMsg = { type: 'configure', settings }
    this.write(this.configureMsg)
  }

  /** Send a request. Resolves with its terminal event, no matter what. */
  request(type: AgentRequestType, payload: Record<string, unknown> = {}, timeoutMs?: number): {
    id: string
    done: Promise<TerminalEvent>
  } {
    const id = `r${++this.seq}`
    const ms = timeoutMs ?? this.opts.timeoutMs
    const done = new Promise<TerminalEvent>((resolve) => {
      this.pending.set(id, { timer: this.armTimer(id, ms, resolve), timeoutMs: ms, resolve })
    })

    if (!this.write({ id, type, ...payload })) {
      const reason = this.state === 'unavailable' ? 'agent_unavailable' : 'agent_starting'
      const message =
        this.state === 'unavailable'
          ? "My brain (Python) isn't running. " + this.lastError
          : 'Still waking up, try again in a second.'
      setImmediate(() => this.settle(id, { id, type: 'error', reason, message }))
    }
    return { id, done }
  }

  cancel(id: string): void {
    this.write({ type: 'cancel', target: id })
    this.settle(id, { id, type: 'cancelled' })
  }

  private settle(id: string, ev: TerminalEvent): void {
    const p = this.pending.get(id)
    if (!p) return
    clearTimeout(p.timer)
    this.pending.delete(id)
    this.emit('event', ev)
    p.resolve(ev)
  }

  private failAll(reason: string, message: string): void {
    for (const id of [...this.pending.keys()]) this.settle(id, { id, type: 'error', reason, message })
  }

  stop(): void {
    this.stopping = true
    this.failAll('stopped', 'Shutting down.')
    if (this.proc) {
      this.proc.stdin.end()
      const p = this.proc
      setTimeout(() => p.kill(), 500)
    }
  }
}
