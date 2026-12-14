// Little Guy main process: wires config, overlays, the Python agent,
// hotkeys, the tray and the right-click menu together.

import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  net,
  powerMonitor,
  protocol,
  screen,
  session,
  shell,
  Tray
} from 'electron'
import { join, resolve, sep } from 'path'
import { pathToFileURL } from 'url'
import { asRect } from '../shared/drawing'
import type { VoiceActionId } from '../shared/ipc'
import type { TextSize } from '../shared/textSize'
import { AgentBridge } from './agentBridge'
import { ConfigStore, setTextSize, type LoadedConfig } from './config'
import { clearHistory, historyFile, readHistory } from './history'
import { Conductor } from './conductor'
import { AppStateStore } from './appState'
import { dipToPhysical, fromOverlayLocal, screenDeps } from './coords'
import { KeyHookBridge } from './keyhook'
import { log } from './log'
import { buildMenu } from './menu'
import { OverlayManager } from './overlays'
import { paths } from './paths'
import { VoiceController } from './voice'

// Serve files from customize/ to the renderer as lg://pets/<pet>/<file>.
protocol.registerSchemesAsPrivileged([
  { scheme: 'lg', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
])

if (!app.requestSingleInstanceLock()) {
  app.quit()
}

const store = new ConfigStore()
let overlays: OverlayManager
let agent: AgentBridge
let conductor: Conductor
let keyHook: KeyHookBridge
let voice: VoiceController
let tray: Tray | null = null
let hudOn = false
let previewWin: BrowserWindow | null = null

function agentSettings(cfg: LoadedConfig): Record<string, unknown> {
  return {
    ...cfg.settings.agent,
    // One switch in settings.jsonc ("draw.enabled") also tells the AI whether it may draw.
    assistant: { ...cfg.settings.agent.assistant, drawing: cfg.settings.draw.enabled },
    // Push-to-talk speech engine (agent/lgagent/voice). Audio stays on this computer unless "engine" is "openai".
    voice: { enabled: cfg.settings.voice.enabled, ...cfg.settings.voice.recognition },
    tutorialsDir: paths.tutorials,
    contextFile: join(paths.customize, 'context.md'),
    connectionsFile: join(paths.customize, 'connections.jsonc')
  }
}

function registerHotkeys(cfg: LoadedConfig): void {
  globalShortcut.unregisterAll()
  const keys = cfg.settings.hotkeys
  const bind = (accel: string, fn: () => void) => {
    if (!accel) return
    try {
      if (!globalShortcut.register(accel, fn)) log('hotkeys', `"${accel}" is taken by another app`)
    } catch (err) {
      log('hotkeys', `"${accel}" is not a valid shortcut: ${(err as Error).message}`)
    }
  }
  bind(keys.openChat, openChat)
  bind(keys.stop, () => {
    voice.stop()
    conductor.stop()
  })
  bind(keys.pointAtCursor, () => conductor.pointAtCursor())
  bind(keys.circleToAsk, circleToAsk)
  bind(keys.voiceToggle, () => voice.toggle())
}

function circleToAsk(): void {
  overlays.sketchAtCursor()
}

function openChat(): void {
  overlays.focusPet()
  overlays.toPet({ kind: 'openChat' })
}

function menuActions() {
  return {
    openChat,
    circleToAsk,
    reload: () => applyConfig(store.load(), true),
    previewPet,
    openHistoryFile: () => void shell.openPath(historyFile()),
    clearHistory: async () => {
      const { response } = await dialog.showMessageBox({
        type: 'question',
        buttons: ['Clear history', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        message: 'Delete all saved questions and answers?',
        detail: 'This removes logs/history.jsonl. It does not change what Little Guy remembers in the current conversation.'
      })
      if (response === 0) await clearHistory()
    },
    resetVoiceOnboarding: () => voice.resetOnboarding(),
    wakeListening: () => voice.wakeListening,
    setWakeListening: (on: boolean) => voice.setWakeListening(on),
    playVoiceHint: () => overlays.toPet({ kind: 'hint' }),
    setTextSize: (size: TextSize) => {
      const problem = setTextSize(size)
      if (problem) overlays.toPet({ kind: 'say', mood: 'confused', text: problem, sticky: true })
    },
    toggleHud: () => {
      hudOn = !hudOn
      const cfg = store.current
      cfg.settings = { ...cfg.settings, debug: { ...cfg.settings.debug, showHud: hudOn } }
      overlays.updateConfig(cfg)
      conductor.pushHud()
    }
  }
}

function showMenu(win?: BrowserWindow): void {
  buildMenu(conductor, menuActions(), store.current.settings).popup(win ? { window: win } : {})
}

function previewPet(): void {
  if (previewWin && !previewWin.isDestroyed()) {
    previewWin.focus()
    return
  }
  previewWin = new BrowserWindow({
    width: 980,
    height: 720,
    title: 'Little Guy: pet preview',
    autoHideMenuBar: true,
    webPreferences: { preload: join(__dirname, '../preload/index.js'), contextIsolation: true, sandbox: true }
  })
  const query = { preview: '1' }
  if (process.env.ELECTRON_RENDERER_URL) previewWin.loadURL(`${process.env.ELECTRON_RENDERER_URL}?preview=1`)
  else previewWin.loadFile(join(__dirname, '../renderer/index.html'), { query })
}

function applyConfig(cfg: LoadedConfig, rebuild = false): void {
  agent.update({ python: cfg.settings.agent.python, timeoutMs: cfg.settings.agent.timeoutMs, logProtocol: cfg.settings.debug.logProtocol })
  agent.configure(agentSettings(cfg))
  keyHook.setPython(cfg.settings.agent.python)
  keyHook.configure(cfg.settings.voice)
  // voice.enabled false: no key helper running at all (L is never touched).
  if (cfg.settings.voice.enabled && keyHook.state === 'stopped') keyHook.start()
  if (!cfg.settings.voice.enabled && (keyHook.state === 'ready' || keyHook.state === 'starting')) keyHook.stop()
  hudOn = cfg.settings.debug.showHud
  if (rebuild) overlays.build(cfg)
  else overlays.updateConfig(cfg)
  if (previewWin && !previewWin.isDestroyed()) previewWin.webContents.send('lg:config', previewConfig(cfg))
  registerHotkeys(cfg)
  voice.refreshAvailability()
  if (agent.state === 'ready') void conductor.refreshTutorials()
}

function previewConfig(cfg: LoadedConfig) {
  return {
    displayId: -1,
    width: 980,
    height: 720,
    workArea: { x: 0, y: 0, width: 980, height: 720 },
    settings: cfg.settings,
    pet: cfg.pet,
    petError: cfg.petError,
    settingsError: cfg.settingsError,
    tutorials: [],
    revision: cfg.revision
  }
}

function setupIpc(): void {
  const guard = (e: Electron.IpcMainEvent) => overlays.isOurs(e.sender)
  ipcMain.on('lg:ready', (e) => {
    if (previewWin && e.sender === previewWin.webContents) {
      e.sender.send('lg:config', previewConfig(store.current))
      return
    }
    overlays.rendererReady(e.sender)
    conductor.pushHud()
  })
  ipcMain.on('lg:interactive', (e, v: unknown) => guard(e) && overlays.setInteractive(e.sender, v === true))
  ipcMain.on('lg:focus', (e) => guard(e) && overlays.focus(e.sender))
  ipcMain.on('lg:ask', (e, text: unknown, focus: unknown) => {
    if (!guard(e) || typeof text !== 'string' || !text.trim()) return
    // A circled area arrives in overlay coordinates; Python wants physical screen pixels.
    const local = asRect(focus)
    const overlay = overlays.fromSender(e.sender)
    let area: { x: number; y: number; width: number; height: number } | undefined
    if (local && overlay && local.width >= 4 && local.height >= 4) {
      const p = dipToPhysical(fromOverlayLocal(local, overlay.display), screenDeps(screen))
      area = { x: Math.round(p.x), y: Math.round(p.y), width: Math.round(p.width), height: Math.round(p.height) }
    }
    conductor.ask(text.trim().slice(0, 2000), area)
  })
  ipcMain.on('lg:next', (e) => guard(e) && conductor.tutorialNext())
  ipcMain.on('lg:back', (e) => guard(e) && conductor.tutorialBack())
  ipcMain.on('lg:skipcheck', (e) => guard(e) && conductor.skipCheck())
  ipcMain.on('lg:stop', (e) => guard(e) && conductor.stop())
  ipcMain.on('lg:moved', (e, x: unknown, y: unknown) => {
    if (guard(e) && typeof x === 'number' && typeof y === 'number') overlays.petMoved(e.sender, x, y)
  })
  ipcMain.on('lg:menu', (e) => guard(e) && showMenu(overlays.windowFor(e.sender)))
  ipcMain.on('lg:confirm', (e, confirmId: unknown, approved: unknown, remember: unknown) => {
    if (guard(e) && typeof confirmId === 'string') conductor.confirmReply(confirmId, approved === true, remember === true)
  })
  ipcMain.on('lg:reset', (e) => guard(e) && conductor.resetConversation())
  ipcMain.handle('lg:history', (e) => (overlays.isOurs(e.sender) ? readHistory() : []))
  const voiceActions: VoiceActionId[] = ['openMicSettings', 'typeInstead', 'sendIt', 'edit', 'cancel', 'wakeYes', 'wakeNo']
  ipcMain.on('lg:voiceAction', (e, id: unknown, text: unknown) => {
    if (!guard(e) || !voiceActions.includes(id as VoiceActionId)) return
    voice.action(id as VoiceActionId, typeof text === 'string' ? text.slice(0, 2000) : undefined)
  })
  ipcMain.on('lg:hintShown', (e, withCaption: unknown) => guard(e) && voice.hintShown(withCaption === true))
  ipcMain.on('lg:open', (e, url: unknown) => {
    // Only real web links, opened in your normal browser.
    if (guard(e) && typeof url === 'string' && /^https?:\/\//i.test(url)) void shell.openExternal(url)
  })
}

/**
 * Electron approves every permission request by default. Little Guy's pages
 * never need the camera, microphone (the agent records, not the page),
 * location or notifications, so refuse those outright.
 */
function setupPermissions(): void {
  const refused = new Set(['media', 'display-capture', 'geolocation', 'notifications', 'midi', 'midiSysex', 'openExternal'])
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => callback(!refused.has(permission)))
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => !refused.has(permission))
}

function setupProtocol(): void {
  protocol.handle('lg', (req) => {
    const url = new URL(req.url)
    const rel = decodeURIComponent(`${url.hostname}${url.pathname}`)
    const root = resolve(paths.customize)
    const full = resolve(root, rel)
    if (!full.startsWith(root + sep)) return new Response('Forbidden', { status: 403 })
    return net.fetch(pathToFileURL(full).toString())
  })
}

function setupTray(): void {
  const icon = nativeImage.createFromPath(join(__dirname, '../../resources/tray.png'))
  tray = new Tray(icon.isEmpty() ? nativeImage.createEmpty() : icon)
  tray.setToolTip('Little Guy')
  tray.on('click', openChat)
  tray.on('right-click', () => tray?.popUpContextMenu(buildMenu(conductor, menuActions(), store.current.settings)))
}

app.whenReady().then(() => {
  log('app', `starting. root=${paths.root}`)
  setupProtocol()

  const cfg = store.load()
  overlays = new OverlayManager(join(__dirname, '../preload/index.js'))
  agent = new AgentBridge({
    python: cfg.settings.agent.python,
    timeoutMs: cfg.settings.agent.timeoutMs,
    logProtocol: cfg.settings.debug.logProtocol
  })
  conductor = new Conductor(agent, overlays, () => store.current.settings)

  // Push-to-talk: the key helper process watches for a held L (agent/keyhook.py).
  keyHook = new KeyHookBridge(cfg.settings.agent.python)
  voice = new VoiceController(agent, conductor, overlays, keyHook, new AppStateStore(), () => store.current.settings)
  conductor.voiceDescribe = () => voice.describe()
  keyHook.on('state', () => conductor.pushHud())
  agent.on('voiceStatus', () => conductor.pushHud())

  agent.on('state', (state: string) => {
    if (state === 'ready') {
      void conductor.refreshTutorials()
      void conductor.refreshPermissions()
    }
    if (state === 'unavailable') {
      overlays.toPet({ kind: 'say', mood: 'confused', text: agent.lastError, sticky: true })
    }
  })

  setupIpc()
  setupPermissions()
  overlays.build(cfg)
  agent.configure(agentSettings(cfg))
  agent.start()
  keyHook.configure(cfg.settings.voice)
  if (cfg.settings.voice.enabled) keyHook.start()
  voice.refreshAvailability()
  setupTray()
  registerHotkeys(cfg)
  hudOn = cfg.settings.debug.showHud

  store.watch()
  store.on('changed', (next: LoadedConfig) => applyConfig(next))

  let rebuildTimer: NodeJS.Timeout | null = null
  const rebuild = () => {
    if (rebuildTimer) clearTimeout(rebuildTimer)
    rebuildTimer = setTimeout(() => overlays.build(store.current), 400)
  }
  screen.on('display-added', rebuild)
  screen.on('display-removed', () => {
    voice.stop() // the voice panel may have been on that monitor
    rebuild()
  })
  // Locking the PC, sleeping or switching users ends any voice session and
  // makes the key helper forget held keys.
  // Listening for his name stops while the PC is locked or asleep.
  const endVoice = () => {
    voice.stop()
    keyHook.reset()
    voice.setWakePause('locked', true)
  }
  const backAgain = () => {
    keyHook.reset()
    voice.setWakePause('locked', false)
  }
  powerMonitor.on('lock-screen', endVoice)
  powerMonitor.on('suspend', endVoice)
  powerMonitor.on('unlock-screen', backAgain)
  powerMonitor.on('resume', backAgain)
  screen.on('display-metrics-changed', rebuild)

  Menu.setApplicationMenu(null)
})

app.on('second-instance', () => openChat())
app.on('window-all-closed', () => {
  /* keep running in the tray */
})
app.on('render-process-gone', () => voice?.stop())
app.on('will-quit', () => {
  globalShortcut.unregisterAll()
  keyHook?.stop()
  store.close()
  agent?.stop()
})
