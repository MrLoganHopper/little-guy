// Starts agent/keyhook.py (the push-to-talk key helper) and speaks NDJSON
// with it. The helper decides tap vs hold for the L key inside a Windows
// keyboard hook; this side just relays its events to the VoiceController.
//
// The helper exits on its own when we close its stdin (or when Electron
// dies), and Windows removes its hook with it, so the keyboard can never be
// left hooked. See specs/v3-voice-interaction/ARCHITECTURE.md section 3.

import { spawn, type ChildProcessWithoutNullStreams } from 'child_process'
import { EventEmitter } from 'events'
import { createInterface } from 'readline'
import type { Bounds } from '../shared/protocol'
import type { VoiceSettings } from '../shared/settings'
import { log } from './log'
import { paths } from './paths'
import { pythonCandidates, type PythonCandidate } from './python'

export type KeyHookEvent =
  | { type: 'hello'; version: string; hook: 'installed' | 'failed'; detail?: string }
  | { type: 'ptt_down'; t: number; ctx: { typing: boolean; fgRect: Bounds | null; fgProcess: string } }
  | { type: 'ptt_up'; t: number }
  | { type: 'ptt_cancel'; t: number; reason: string }
  /** The foreground app changed whether L may be used (full screen, remote desktop...). */
  | { type: 'ctx'; blocked: boolean; why: string }

export type KeyHookState = 'stopped' | 'starting' | 'ready' | 'unavailable'

export class KeyHookBridge extends EventEmitter {
  state: KeyHookState = 'stopped'
  lastError = ''
  private proc: ChildProcessWithoutNullStreams | null = null
  private crashes: number[] = []
  private stopping = false
  private config: Record<string, unknown> | null = null
  private pauses = new Set<string>()

  constructor(private python: string) {
    super()
  }

  setPython(python: string): void {
    this.python = python
  }

  start(): void {
    if (process.platform !== 'win32') {
      this.setState('unavailable', 'push-to-talk needs Windows')
      return
    }
    this.stopping = false
    this.setState('starting')
    this.tryCandidate(pythonCandidates(this.python), 0)
  }

  private setState(state: KeyHookState, why = ''): void {
    this.state = state
    if (why) this.lastError = why
    this.emit('state', state)
  }

  private tryCandidate(list: PythonCandidate[], index: number): void {
    if (index >= list.length) {
      log('keyhook', 'could not start Python for the key helper')
      this.setState('unavailable', 'Python not found')
      return
    }
    const { cmd, args } = list[index]
    const proc = spawn(cmd, [...args, '-u', 'keyhook.py'], {
      cwd: paths.agent,
      env: { ...process.env, PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8' },
      windowsHide: true
    })
    let started = false
    proc.on('error', (err: NodeJS.ErrnoException) => {
      if (!started && err.code === 'ENOENT') return this.tryCandidate(list, index + 1)
      log('keyhook', 'process error:', err.message)
    })
    proc.on('spawn', () => {
      started = true
      this.proc = proc
      createInterface({ input: proc.stdout }).on('line', (line) => this.onLine(line))
      createInterface({ input: proc.stderr }).on('line', (line) => log('keyhook', line))
      if (this.config) this.write(this.config)
      for (const reason of this.pauses) this.write({ type: 'pause', reason })
    })
    proc.on('exit', (code) => {
      if (!started) return
      this.proc = null
      log('keyhook', `exited (code ${code})`)
      // A key may have been held when it died: let the voice session end cleanly.
      this.emit('event', { type: 'ptt_cancel', t: Date.now(), reason: 'helper_exited' } satisfies KeyHookEvent)
      if (this.stopping) return this.setState('stopped')
      const now = Date.now()
      this.crashes = this.crashes.filter((t) => now - t < 60000).concat(now)
      if (this.crashes.length > 3) {
        this.setState('unavailable', 'the key helper keeps crashing')
        return
      }
      setTimeout(() => this.start(), 800)
    })
  }

  private onLine(line: string): void {
    let ev: KeyHookEvent
    try {
      ev = JSON.parse(line)
    } catch {
      return
    }
    if (ev.type === 'hello') {
      if (ev.hook === 'installed') this.setState('ready')
      else this.setState('unavailable', ev.detail ?? 'the keyboard hook failed to install')
      log('keyhook', `hello: hook ${ev.hook}${ev.detail ? ` (${ev.detail})` : ''}`)
      return
    }
    this.emit('event', ev)
  }

  private write(msg: Record<string, unknown>): void {
    if (!this.proc) return
    this.proc.stdin.write(JSON.stringify(msg) + '\n')
  }

  configure(v: VoiceSettings): void {
    this.config = {
      type: 'config',
      enabled: v.enabled,
      key: v.key,
      holdMs: v.holdMs,
      holdMsInTextFields: v.holdMsInTextFields,
      burstGateMs: v.burstGateMs,
      maxHoldMs: 60000,
      altKey: v.altKey,
      passThroughApps: v.passThroughApps,
      ownPid: process.pid
    }
    this.write(this.config)
  }

  /** L types normally until every pause reason is resumed (e.g. a permission question is showing). */
  pause(reason: string): void {
    if (this.pauses.has(reason)) return
    this.pauses.add(reason)
    this.write({ type: 'pause', reason })
  }

  resume(reason: string): void {
    if (!this.pauses.delete(reason)) return
    this.write({ type: 'resume', reason })
  }

  /** Hands-free session open: Esc cancels it (watched, not swallowed). */
  armEsc(on: boolean): void {
    this.write({ type: on ? 'arm_esc' : 'disarm_esc' })
  }

  /** Type the letter the user probably meant (a misfire in a text field). */
  injectL(): void {
    this.write({ type: 'inject_l' })
  }

  /** Forget held keys (lock screen, resume from sleep) and reinstall the hook. */
  reset(): void {
    this.write({ type: 'reset' })
  }

  stop(): void {
    this.stopping = true
    if (this.proc) {
      const p = this.proc
      p.stdin.end()
      setTimeout(() => p.kill(), 800)
    }
  }
}
