// One transparent, click-through, always-on-top window per monitor.
//
// The window ignores the mouse (clicks fall through to your apps) except
// while the cursor is over Little Guy, his speech bubble or the chat box.
// The renderer tells us when that happens via setInteractive().

import { BrowserWindow, screen, type Display } from 'electron'
import { join } from 'path'
import type { OverlayConfig, PetCommand, HudInfo, VoiceOnboarding, VoiceUiCommand } from '../shared/ipc'
import type { TutorialSummary } from '../shared/protocol'
import type { LoadedConfig } from './config'
import { log } from './log'

interface Overlay {
  display: Display
  win: BrowserWindow
  interactive: boolean
  ready: boolean
  queue: PetCommand[]
}

export class OverlayManager {
  private overlays = new Map<number, Overlay>()
  petDisplayId: number | null = null
  petPosition: { x: number; y: number } | null = null
  private config!: LoadedConfig
  private tutorials: TutorialSummary[] = []
  private voiceOnboarding: VoiceOnboarding | undefined

  constructor(private preloadPath: string) {}

  build(config: LoadedConfig): void {
    this.config = config
    this.destroyAll()
    const displays = screen.getAllDisplays()
    for (const d of displays) this.create(d)
    const primary = screen.getPrimaryDisplay().id
    if (this.petDisplayId === null || !this.overlays.has(this.petDisplayId)) {
      this.petDisplayId = primary
      this.petPosition = null
    }
    this.send(this.petDisplayId, {
      kind: 'show',
      x: this.petPosition?.x,
      y: this.petPosition?.y,
      entrance: 'none'
    })
  }

  private create(display: Display): void {
    const b = display.bounds
    const win = new BrowserWindow({
      x: b.x,
      y: b.y,
      width: b.width,
      height: b.height,
      title: 'Little Guy Overlay',
      transparent: true,
      backgroundColor: '#00000000',
      frame: false,
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      focusable: true,
      show: false,
      webPreferences: {
        preload: this.preloadPath,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        spellcheck: false
      }
    })
    win.setBounds(b) // re-apply: mixed-DPI setups sometimes size the first pass wrong
    win.setAlwaysOnTop(true, 'screen-saver')
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    win.setIgnoreMouseEvents(true, { forward: true })
    win.setContentProtection(this.config.settings.overlay.excludeFromCapture)
    win.webContents.on('render-process-gone', (_e, details) => log('overlay', 'renderer crashed:', details.reason))
    win.on('page-title-updated', (e) => e.preventDefault()) // keep a stable, recognizable title
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (e) => e.preventDefault())

    const overlay: Overlay = { display, win, interactive: false, ready: false, queue: [] }
    this.overlays.set(display.id, overlay)

    win.once('ready-to-show', () => win.showInactive())
    if (process.env.ELECTRON_RENDERER_URL) {
      win.loadURL(process.env.ELECTRON_RENDERER_URL)
    } else {
      win.loadFile(join(__dirname, '../renderer/index.html'))
    }
  }

  private overlayConfig(o: Overlay): OverlayConfig {
    const b = o.display.bounds
    const w = o.display.workArea
    return {
      displayId: o.display.id,
      width: b.width,
      height: b.height,
      workArea: { x: w.x - b.x, y: w.y - b.y, width: w.width, height: w.height },
      settings: this.config.settings,
      pet: this.config.pet,
      petError: this.config.petError,
      settingsError: this.config.settingsError,
      tutorials: this.tutorials,
      revision: this.config.revision,
      voiceOnboarding: this.voiceOnboarding
    }
  }

  /** Called when an overlay's renderer says it's ready for its config. */
  rendererReady(sender: Electron.WebContents): void {
    const o = this.fromSender(sender)
    if (!o) return
    o.ready = true
    o.win.webContents.send('lg:config', this.overlayConfig(o))
    for (const cmd of o.queue.splice(0)) o.win.webContents.send('lg:command', cmd)
  }

  updateConfig(config: LoadedConfig): void {
    this.config = config
    for (const o of this.overlays.values()) {
      o.win.setContentProtection(config.settings.overlay.excludeFromCapture)
      if (o.ready) o.win.webContents.send('lg:config', this.overlayConfig(o))
    }
  }

  setTutorials(list: TutorialSummary[]): void {
    this.tutorials = list
    for (const o of this.overlays.values()) {
      if (o.ready) o.win.webContents.send('lg:config', this.overlayConfig(o))
    }
  }

  setVoiceOnboarding(v: VoiceOnboarding): void {
    const same = JSON.stringify(v) === JSON.stringify(this.voiceOnboarding)
    this.voiceOnboarding = v
    if (same) return
    for (const o of this.overlays.values()) {
      if (o.ready) o.win.webContents.send('lg:config', this.overlayConfig(o))
    }
  }

  hasDisplay(displayId: number): boolean {
    return this.overlays.has(displayId)
  }

  /** Voice panel commands go to one overlay only (the panel's monitor). Dropped if it isn't ready. */
  sendVoice(displayId: number, cmd: VoiceUiCommand): void {
    const o = this.overlays.get(displayId)
    if (o?.ready && !o.win.isDestroyed()) o.win.webContents.send('lg:voice', cmd)
  }

  send(displayId: number | null, cmd: PetCommand): void {
    if (displayId === null) return
    const o = this.overlays.get(displayId)
    if (!o) return
    if (o.ready) o.win.webContents.send('lg:command', cmd)
    else o.queue.push(cmd)
  }

  /** Send to whichever display the pet is on. */
  toPet(cmd: PetCommand): void {
    this.send(this.petDisplayId, cmd)
  }

  /** Move the pet to another monitor (it "poofs" across). */
  movePetTo(displayId: number): void {
    if (displayId === this.petDisplayId || !this.overlays.has(displayId)) return
    this.toPet({ kind: 'hide' })
    this.petDisplayId = displayId
    this.petPosition = null
    this.toPet({ kind: 'show', entrance: 'poof' })
  }

  /** Circle to ask: the pet hops to the monitor under your mouse and hands you a pen. */
  sketchAtCursor(): void {
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    this.movePetTo(display.id)
    this.focusPet()
    this.toPet({ kind: 'sketch' })
  }

  hud(info: HudInfo): void {
    for (const o of this.overlays.values()) if (o.ready) o.win.webContents.send('lg:hud', info)
  }

  setInteractive(sender: Electron.WebContents, interactive: boolean): void {
    const o = this.fromSender(sender)
    if (!o || o.interactive === interactive) return
    o.interactive = interactive
    if (interactive) o.win.setIgnoreMouseEvents(false)
    else o.win.setIgnoreMouseEvents(true, { forward: true })
  }

  focus(sender: Electron.WebContents): void {
    const o = this.fromSender(sender)
    if (!o) return
    o.win.focus()
    o.win.webContents.focus()
  }

  focusPet(): void {
    const o = this.petDisplayId !== null ? this.overlays.get(this.petDisplayId) : undefined
    if (!o) return
    o.win.focus()
    o.win.webContents.focus()
  }

  petMoved(sender: Electron.WebContents, x: number, y: number): void {
    const o = this.fromSender(sender)
    if (o && o.display.id === this.petDisplayId) this.petPosition = { x, y }
  }

  fromSender(sender: Electron.WebContents): Overlay | undefined {
    for (const o of this.overlays.values()) if (o.win.webContents === sender) return o
    return undefined
  }

  isOurs(sender: Electron.WebContents): boolean {
    return this.fromSender(sender) !== undefined
  }

  windowFor(sender: Electron.WebContents): BrowserWindow | undefined {
    return this.fromSender(sender)?.win
  }

  destroyAll(): void {
    for (const o of this.overlays.values()) if (!o.win.isDestroyed()) o.win.destroy()
    this.overlays.clear()
  }
}
