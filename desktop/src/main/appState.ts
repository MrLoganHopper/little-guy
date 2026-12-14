// Little Guy's own small memory between runs: userData/state.json.
// Right now it only holds voice onboarding (has the user discovered "hold L
// to talk" yet, and how many hints they've seen). It deliberately does not
// live in customize/ (saving there reloads every overlay) or in the repo.

import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { fresh, parseState, type StateFile, type VoiceOnboardingState, type WakeConsent } from '../shared/stateFile'
import { log } from './log'

export class AppStateStore {
  private data: StateFile = fresh()
  readonly file: string

  constructor(file = join(app.getPath('userData'), 'state.json')) {
    this.file = file
    try {
      if (existsSync(file)) this.data = parseState(readFileSync(file, 'utf8'))
    } catch (err) {
      log('state', 'could not read state.json, starting fresh:', (err as Error).message)
    }
  }

  get voice(): VoiceOnboardingState {
    return { ...this.data.voice }
  }

  markVoiceDiscovered(): boolean {
    if (this.data.voice.discovered) return false
    this.data.voice = { ...this.data.voice, discovered: true, discoveredAt: new Date().toISOString() }
    this.save()
    log('state', 'voice discovered: onboarding hint retired')
    return true
  }

  recordHintShown(withCaption: boolean): void {
    const v = this.data.voice
    this.data.voice = {
      ...v,
      hintsShown: v.hintsShown + 1,
      captionShown: v.captionShown || withCaption,
      lastHintAt: new Date().toISOString()
    }
    this.save()
  }

  resetVoiceOnboarding(): void {
    this.data.voice = fresh().voice
    this.save()
    log('state', 'voice onboarding reset (listen-for-my-name will be asked again)')
  }

  setWakeConsent(consent: WakeConsent): void {
    if (this.data.voice.wakeConsent === consent) return
    this.data.voice = { ...this.data.voice, wakeConsent: consent }
    this.save()
    log('state', `listen for my name: ${consent}`)
  }

  private save(): void {
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      const tmp = `${this.file}.tmp`
      writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8')
      renameSync(tmp, this.file)
    } catch (err) {
      log('state', 'could not save state.json:', (err as Error).message)
    }
  }
}
