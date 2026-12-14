// The only bridge between the overlay web page and Electron.
// Keep it narrow: the page can ask for things, it can't run Node code.

import { contextBridge, ipcRenderer } from 'electron'
import type { HudInfo, LittleGuyApi, OverlayConfig, PetCommand, VoiceUiCommand } from '../shared/ipc'

const api: LittleGuyApi = {
  onConfig: (cb) => {
    ipcRenderer.on('lg:config', (_e, cfg: OverlayConfig) => cb(cfg))
  },
  onCommand: (cb) => {
    ipcRenderer.on('lg:command', (_e, cmd: PetCommand) => cb(cmd))
  },
  onHud: (cb) => {
    ipcRenderer.on('lg:hud', (_e, info: HudInfo) => cb(info))
  },
  ready: () => ipcRenderer.send('lg:ready'),
  setInteractive: (v) => ipcRenderer.send('lg:interactive', v),
  focus: () => ipcRenderer.send('lg:focus'),
  ask: (text, focus) => ipcRenderer.send('lg:ask', text, focus),
  tutorialNext: () => ipcRenderer.send('lg:next'),
  tutorialBack: () => ipcRenderer.send('lg:back'),
  skipCheck: () => ipcRenderer.send('lg:skipcheck'),
  stop: () => ipcRenderer.send('lg:stop'),
  petMoved: (x, y) => ipcRenderer.send('lg:moved', x, y),
  contextMenu: () => ipcRenderer.send('lg:menu'),
  confirmReply: (confirmId, approved, remember) => ipcRenderer.send('lg:confirm', confirmId, approved, remember === true),
  openLink: (url) => ipcRenderer.send('lg:open', url),
  resetConversation: () => ipcRenderer.send('lg:reset'),
  historyList: () => ipcRenderer.invoke('lg:history'),
  onVoice: (cb) => {
    ipcRenderer.on('lg:voice', (_e, cmd: VoiceUiCommand) => cb(cmd))
  },
  voiceAction: (id, text) => ipcRenderer.send('lg:voiceAction', id, typeof text === 'string' ? text : undefined),
  hintShown: (withCaption) => ipcRenderer.send('lg:hintShown', withCaption === true)
}

contextBridge.exposeInMainWorld('littleGuy', api)
