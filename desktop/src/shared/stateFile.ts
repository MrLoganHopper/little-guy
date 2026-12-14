// The shape of userData/state.json and a forgiving parser (pure, unit tested).
// main/appState.ts reads and writes the file.

export interface VoiceOnboardingState {
  discovered: boolean
  discoveredAt?: string
  hintsShown: number
  captionShown: boolean
  lastHintAt?: string
  /** Listen for my name: asked yet, and the answer. The microphone stays off until 'yes'. */
  wakeConsent: WakeConsent
}

export type WakeConsent = 'unasked' | 'yes' | 'no'

export interface StateFile {
  version: 1
  voice: VoiceOnboardingState
}

export const fresh = (): StateFile => ({
  version: 1,
  voice: { discovered: false, hintsShown: 0, captionShown: false, wakeConsent: 'unasked' }
})

export function parseState(text: string): StateFile {
  try {
    const v = JSON.parse(text) as Partial<StateFile>
    const voice = (v.voice ?? {}) as Partial<VoiceOnboardingState>
    return {
      version: 1,
      voice: {
        discovered: voice.discovered === true,
        discoveredAt: typeof voice.discoveredAt === 'string' ? voice.discoveredAt : undefined,
        hintsShown: typeof voice.hintsShown === 'number' && voice.hintsShown >= 0 ? Math.floor(voice.hintsShown) : 0,
        captionShown: voice.captionShown === true,
        lastHintAt: typeof voice.lastHintAt === 'string' ? voice.lastHintAt : undefined,
        wakeConsent: voice.wakeConsent === 'yes' || voice.wakeConsent === 'no' ? voice.wakeConsent : 'unasked'
      }
    }
  } catch {
    return fresh()
  }
}

