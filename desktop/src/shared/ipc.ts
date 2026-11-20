// Messages between Electron's main process and the overlay renderers.

import type { Rect } from './geometry'
import type { NormalizedPet } from './pet'
import type { AgentStatusState, TutorialInfo, TutorialSummary } from './protocol'
import type { Settings } from './settings'

export type Mood = 'normal' | 'happy' | 'confused'

/** Commands main sends to one overlay. Coordinates are overlay-local DIP. */
export type PetCommand =
  | { kind: 'show'; x?: number; y?: number; entrance?: 'poof' | 'none' }
  | { kind: 'hide' }
  | { kind: 'openChat' }
  | { kind: 'status'; state: AgentStatusState; text: string }
  | {
      kind: 'point'
      target: Rect
      label: string
      instruction: string
      lead?: string
      tutorial?: TutorialInfo
      guess?: boolean
    }
  | { kind: 'say'; text: string; mood: Mood; tutorial?: TutorialInfo; sticky?: boolean; answer?: boolean }
  | { kind: 'confirm'; confirmId: string; text: string }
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
  ask(text: string): void
  tutorialNext(): void
  tutorialBack(): void
  stop(): void
  petMoved(x: number, y: number): void
  contextMenu(): void
  confirmReply(confirmId: string, approved: boolean): void
  openLink(url: string): void
  resetConversation(): void
}
