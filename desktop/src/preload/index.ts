// The only bridge between the overlay web page and Electron.
// Keep it narrow: the page can ask for things, it can't run Node code.

import { contextBridge, ipcRenderer } from 'electron'
import type { HudInfo, LittleGuyApi, OverlayConfig, PetCommand } from '../shared/ipc'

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
  ask: (text) => ipcRenderer.send('lg:ask', text),
  tutorialNext: () => ipcRenderer.send('lg:next'),
  tutorialBack: () => ipcRenderer.send('lg:back'),
  stop: () => ipcRenderer.send('lg:stop'),
  petMoved: (x, y) => ipcRenderer.send('lg:moved', x, y),
  contextMenu: () => ipcRenderer.send('lg:menu'),
  confirmReply: (confirmId, approved) => ipcRenderer.send('lg:confirm', confirmId, approved),
  openLink: (url) => ipcRenderer.send('lg:open', url),
  resetConversation: () => ipcRenderer.send('lg:reset')
}

contextBridge.exposeInMainWorld('littleGuy', api)
