// The shape of customize/settings.jsonc and its defaults.
// Anything missing from your settings file falls back to these values.

import type { Ink } from './drawing'

export type MovementStyle = 'walk' | 'fly' | 'teleport'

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
  }
  overlay: {
    excludeFromCapture: boolean
  }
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
    done: ['Nice work!', 'You did it!']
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
    circleToAsk: 'Control+Shift+D'
  },
  overlay: { excludeFromCapture: true },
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
