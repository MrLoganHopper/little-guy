// The shape of customize/settings.jsonc and its defaults.
// Anything missing from your settings file falls back to these values.

import type { Ink } from './drawing'

export type MovementStyle = 'walk' | 'fly' | 'teleport'

/** Push-to-talk (hold L). See specs/v3-voice-interaction/SPEC.md section 8. */
export interface VoiceSettings {
  enabled: boolean
  /** Letter key held to talk. */
  key: string
  holdMs: number
  /** Hold needed while a text field has the caret. 0 = never listen while typing in a field. */
  holdMsInTextFields: number
  burstGateMs: number
  /** "" (off) or "RightCtrl": an extra trigger that is watched but never swallowed. */
  altKey: string
  /** Process names where L is never intercepted. */
  passThroughApps: string[]
  maxSeconds: number
  /** "Tip: hold L to talk instead" under the chat box until voice is first used. */
  showTip: boolean
  hint: { enabled: boolean; firstAfterMs: number; backoffMinutes: number[]; maxPerSession: number }
  /** Sent to the Python agent. */
  recognition: { engine: string; model: string; finalModel: string; language: string; vocabulary: string[] }
  /** Listen for my name: say "Little Guy" (or another wake word) instead of holding L. */
  wake: WakeSettings
}

export interface WakeSettings {
  /** Offer it (he asks once before turning the microphone on). false = never listen for the name. */
  enabled: boolean
  /** Said at the start of what you say: "Little Guy, where is...", "Yo, how do I...". */
  words: string[]
  /** After he answers a spoken question, listen this long for a follow-up without the name. 0 = off. */
  followUpSeconds: number
  /** Hands-free: this much quiet after you speak sends the question. */
  endOfSpeechMs: number
  /** Only the name was said ("Little Guy?"): wait this long for the question. */
  waitAfterNameMs: number
}

export interface Settings {
  pet: {
    name: string
    scale: number
    startPosition: 'bottom-right' | 'bottom-left' | 'center'
  }
  behavior: {
    movement: MovementStyle
    walkSpeed: number
    flySpeed: number
    maxTravelMs: number
    wander: boolean
    wanderEveryMs: [number, number]
    gravity: boolean
    sleepAfterMs: number
    goHomeAfterMs: number
    autoAdvance: boolean
    autoAdvanceDelayMs: number
  }
  bubble: {
    autoHideMs: number
    maxWidth: number
    answerMaxWidth: number
    typewriter: boolean
    typewriterCharsPerSecond: number
  }
  highlight: {
    enabled: boolean
    padding: number
    style: 'pulse' | 'solid'
  }
  theme: {
    font: string
    fontSize: number
    bubbleBackground: string
    bubbleText: string
    accent: string
    accentText: string
    highlight: string
    radius: number
    shadow: boolean
  }
  personality: {
    greeting: string[]
    placeholder: string
    searching: string[]
    thinking: string[]
    looking: string[]
    found: string[]
    guess: string[]
    notFound: string[]
    error: string[]
    done: string[]
    listening: string[]
    listeningNoPartials: string[]
    wrappingUp: string[]
    gotIt: string[]
    cancelled: string[]
    didntHear: string[]
    micDenied: string[]
    micMissing: string[]
    sttFailed: string[]
    voiceOff: string[]
    voiceHint: string[]
    voiceTip: string
    /** Only his name was said: the panel heading while he waits for the question. */
    wakeAck: string[]
    /** Asked once, before the microphone stays on to listen for his name. */
    wakeAsk: string
    wakeOn: string[]
    wakeOff: string[]
  }
  draw: {
    enabled: boolean
    strokeMs: number
    beatPauseMs: number
    msPerChar: number
    font: string
    roughness: number
    strokeWidth: number
    colors: Record<Ink, string>
    boardWidth: number
    sketchColor: string
  }
  hotkeys: {
    openChat: string
    stop: string
    pointAtCursor: string
    circleToAsk: string
    /** Optional: press once to start listening, again to send (for when holding L can't work). */
    voiceToggle: string
  }
  overlay: {
    excludeFromCapture: boolean
  }
  voice: VoiceSettings
  agent: {
    python: string
    timeoutMs: number
    tutorialMode: 'live' | 'scripted' | 'live-with-fallback'
    matching: { confidentScore: number; minScore: number }
    ai: {
      enabled: boolean
      provider: 'auto' | 'chatgpt' | 'anthropic' | 'openai'
      anthropicModel: string
      openaiModel: string
      chatgptModel: string
      vision: boolean
      maxImageEdge: number
    }
    assistant: { enabled: boolean; maxSteps: number; memoryMinutes: number; summaryItemsPerSource: number }
  }
  debug: {
    showHud: boolean
    logProtocol: boolean
  }
}

export const DEFAULT_SETTINGS: Settings = {
  pet: { name: 'little-guy', scale: 1, startPosition: 'bottom-right' },
  behavior: {
    movement: 'walk',
    walkSpeed: 900,
    flySpeed: 1400,
    maxTravelMs: 1400,
    wander: true,
    wanderEveryMs: [12000, 30000],
    gravity: true,
    sleepAfterMs: 180000,
    goHomeAfterMs: 1500,
    autoAdvance: true,
    autoAdvanceDelayMs: 900
  },
  bubble: { autoHideMs: 6000, maxWidth: 320, answerMaxWidth: 460, typewriter: true, typewriterCharsPerSecond: 60 },
  highlight: { enabled: true, padding: 6, style: 'pulse' },
  theme: {
    font: '"Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif',
    fontSize: 16,
    bubbleBackground: '#FFFDF7',
    bubbleText: '#2B2118',
    accent: '#002BFF', // Little Guy's outline blue
    accentText: '#FFFFFF',
    highlight: '#002BFF',
    radius: 16,
    shadow: true
  },
  personality: {
    greeting: ['What is it now?', 'Yes?', 'What do you need?'],
    placeholder: 'Where is...?',
    searching: ['Let me look...', 'Hmm, searching...'],
    thinking: ['Thinking...', 'Give me a sec...'],
    looking: ['Looking closely at your screen...'],
    found: ['Right here!', 'Found it!', 'Over here!'],
    guess: ['I think it might be this one.'],
    notFound: ["I couldn't find that one.", 'Hmm, I don\'t see it.'],
    error: ['Oops, something went wrong.'],
    done: ['Nice work!', 'You did it!'],
    listening: ['Listening...', "Go on, I'm listening..."],
    listeningNoPartials: ["I'm all ears..."],
    wrappingUp: ['Wrapping up...'],
    gotIt: ['Got it...', 'Okay...'],
    cancelled: ['Okay, never mind.'],
    didntHear: ["I didn't catch that. Hold L and talk to me, or click me to type."],
    micDenied: ["I can't hear you. Microphone access is off for desktop apps in Windows settings."],
    micMissing: ["I can't find a microphone. You can still type to me."],
    sttFailed: ['My ears glitched. Try again, or type it.'],
    voiceOff: ["Voice isn't set up yet. Run setup.bat, or type to me."],
    voiceHint: ['Hold L to talk to me!'],
    voiceTip: 'Tip: hold L to talk instead',
    wakeAck: ['Yes?', 'Hm?', "What's up?"],
    wakeAsk:
      'Want me to listen for my name? Then you can just say "Little Guy" (or "hey", "yo", "dude") and ask. ' +
      'Your microphone stays on while I run, and what you say stays on this computer.',
    wakeOn: ["Okay! Say my name and I'll listen.", 'Got it. Just say "Little Guy".'],
    wakeOff: ['Okay, I won\'t listen for my name. Hold L to talk to me.']
  },
  draw: {
    enabled: true,
    strokeMs: 550,
    beatPauseMs: 900,
    msPerChar: 38,
    font: '"Segoe Print", "Comic Sans MS", "Chalkboard SE", cursive',
    roughness: 1.4,
    strokeWidth: 3,
    colors: { accent: '#002BFF', red: '#E5484D', blue: '#3E7BFA', green: '#2FA36B', yellow: '#FFD84D' },
    boardWidth: 720,
    sketchColor: '#002BFF'
  },
  hotkeys: {
    openChat: 'Control+Shift+Space',
    stop: 'Control+Shift+X',
    pointAtCursor: 'Control+Shift+P',
    circleToAsk: 'Control+Shift+D',
    voiceToggle: ''
  },
  overlay: { excludeFromCapture: true },
  voice: {
    enabled: true,
    key: 'L',
    holdMs: 300,
    holdMsInTextFields: 400,
    burstGateMs: 250,
    altKey: '',
    passThroughApps: ['Photoshop.exe'],
    maxSeconds: 30,
    showTip: true,
    hint: { enabled: true, firstAfterMs: 60000, backoffMinutes: [5, 15, 30], maxPerSession: 4 },
    recognition: {
      engine: 'auto',
      model: '',
      finalModel: 'moonshine-base-en',
      language: 'en',
      vocabulary: ['Little Guy', 'Figma', 'Blender', 'File Explorer', 'Brightspace']
    },
    wake: {
      enabled: true,
      words: ['little guy', 'little dude', 'dude', 'bro', 'yo', 'hey', 'dog'],
      followUpSeconds: 8,
      endOfSpeechMs: 1000,
      waitAfterNameMs: 6000
    }
  },
  agent: {
    python: '',
    timeoutMs: 60000,
    tutorialMode: 'live-with-fallback',
    matching: { confidentScore: 0.62, minScore: 0.4 },
    ai: {
      enabled: true,
      provider: 'auto',
      anthropicModel: 'claude-sonnet-5-5',
      openaiModel: 'gpt-6.1-terra',
      chatgptModel: '',
      vision: true,
      maxImageEdge: 1568
    },
    assistant: { enabled: true, maxSteps: 8, memoryMinutes: 30, summaryItemsPerSource: 3 }
  },
  debug: { showHud: false, logProtocol: false }
}

type Plain = Record<string, unknown>

function isPlain(v: unknown): v is Plain {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** Recursively overlay `override` onto `base`. Arrays and primitives replace. */
export function deepMerge<T>(base: T, override: unknown): T {
  if (!isPlain(base) || !isPlain(override)) return (override === undefined ? base : override) as T
  const out: Plain = { ...base }
  for (const [key, value] of Object.entries(override)) {
    if (value === undefined) continue
    out[key] = isPlain(out[key]) && isPlain(value) ? deepMerge(out[key], value) : value
  }
  return out as T
}

export function pick<T>(list: T[], fallback: T): T {
  if (!list || list.length === 0) return fallback
  return list[Math.floor(Math.random() * list.length)]
}
