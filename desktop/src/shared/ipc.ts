// Messages between Electron's main process and the overlay renderers.

import type { Drawing } from './drawing'
import type { HistoryEntry } from './history'
import type { Rect } from './geometry'
import type { NormalizedPet } from './pet'
import type { AgentStatusState, TutorialInfo, TutorialSummary } from './protocol'
import type { Settings } from './settings'

export type Mood = 'normal' | 'happy' | 'confused'

/** Buttons on Little Guy's voice error bubbles and the Edit button. */
export type VoiceActionId = 'openMicSettings' | 'typeInstead' | 'sendIt' | 'edit' | 'cancel' | 'wakeYes' | 'wakeNo'

export interface BubbleAction {
  id: VoiceActionId
  label: string
  primary?: boolean
}

/** Main → the one overlay showing the voice panel (channel lg:voice). */
export type VoiceUiCommand =
  | { kind: 'open'; sid: number; heading: string; cloud: boolean }
  | { kind: 'micLive'; sid: number; streaming: boolean; waiting: string }
  | { kind: 'level'; sid: number; rms: number; peak: number }
  | { kind: 'text'; sid: number; stable: string; tail: string; final: boolean }
  | { kind: 'heading'; sid: number; text: string }
  | { kind: 'close'; sid: number; outcome: 'submit' | 'cancel' | 'misfire' | 'error' }

/** Onboarding for voice, from userData/state.json. */
export interface VoiceOnboarding {
  discovered: boolean
  hintsShown: number
  captionShown: boolean
  /** Voice can work right now (key helper and speech engine are up). */
  available: boolean
}

/** Commands main sends to one overlay. Coordinates are overlay-local DIP. */
export type PetCommand =
  | { kind: 'show'; x?: number; y?: number; entrance?: 'poof' | 'none' }
  | { kind: 'hide' }
  | { kind: 'openChat'; draft?: string }
  | {
      kind: 'status'
      state: AgentStatusState
      text: string
      asked?: string
      tutorial?: TutorialInfo
      /** A spoken question: offer Edit next to Cancel. */
      voice?: { transcript: string }
    }
  | {
      kind: 'point'
      target: Rect
      label: string
      instruction: string
      lead?: string
      tutorial?: TutorialInfo
      guess?: boolean
      asked?: string
    }
  | {
      kind: 'say'
      text: string
      mood: Mood
      tutorial?: TutorialInfo
      sticky?: boolean
      answer?: boolean
      asked?: string
      actions?: BubbleAction[]
      /** Text handed back with the action (e.g. the transcript for Send it / Edit). */
      actionText?: string
    }
  | { kind: 'confirm'; confirmId: string; text: string; canRemember?: boolean; suggestRemember?: boolean }
  /** Draw on screen or on the whiteboard card. Screen rects are already overlay-local DIP. */
  | { kind: 'draw'; drawing: Drawing; asked?: string }
  /** Circle to ask: let the user draw around something, then open the chat. */
  | { kind: 'sketch' }
  /** Play the voice onboarding hint now (Testing menu). */
  | { kind: 'hint' }
  | { kind: 'clear' }

export interface OverlayConfig {
  displayId: number
  /** Size of this overlay in DIP. */
  width: number
  height: number
  /** Usable area (excludes the taskbar), overlay-local DIP. */
  workArea: Rect
  settings: Settings
  pet: NormalizedPet | null
  petError: string | null
  settingsError: string | null
  tutorials: TutorialSummary[]
  /** Bumped on every reload so the renderer knows assets changed. */
  revision: number
  voiceOnboarding?: VoiceOnboarding
}

export interface HudInfo {
  agent: string
  lastEvent: string
}

/** The API the preload script exposes as window.littleGuy. */
export interface LittleGuyApi {
  onConfig(cb: (config: OverlayConfig) => void): void
  onCommand(cb: (cmd: PetCommand) => void): void
  onHud(cb: (info: HudInfo) => void): void
  ready(): void
  setInteractive(interactive: boolean): void
  focus(): void
  /** `focus` is the area the user circled, in this overlay's coordinates. */
  ask(text: string, focus?: Rect): void
  tutorialNext(): void
  tutorialBack(): void
  /** Move on without waiting for the step's check. */
  skipCheck(): void
  stop(): void
  petMoved(x: number, y: number): void
  contextMenu(): void
  /** `remember`: the user chose "Always allow". */
  confirmReply(confirmId: string, approved: boolean, remember?: boolean): void
  openLink(url: string): void
  resetConversation(): void
  /** Your questions and answers from the last 7 days, newest first. */
  historyList(): Promise<HistoryEntry[]>
  onVoice(cb: (cmd: VoiceUiCommand) => void): void
  /** A button on a voice bubble (Open settings, Type instead, Send it, Edit, Cancel). */
  voiceAction(id: VoiceActionId, text?: string): void
  /** The onboarding hint just played (main counts it in state.json). */
  hintShown(withCaption: boolean): void
}
