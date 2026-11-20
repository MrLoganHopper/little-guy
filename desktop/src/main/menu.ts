// The right-click menu (on Little Guy) and the tray menu share this template.

import { app, BrowserWindow, Menu, shell, type MenuItemConstructorOptions } from 'electron'
import { join } from 'path'
import type { Settings } from '../shared/settings'
import type { Conductor } from './conductor'
import { paths } from './paths'

export interface MenuActions {
  openChat(): void
  reload(): void
  previewPet(): void
  toggleHud(): void
}

export function buildMenu(conductor: Conductor, actions: MenuActions, settings: Settings): Menu {
  const tutorialItems: MenuItemConstructorOptions[] = conductor.tutorials.length
    ? conductor.tutorials.map((t) => ({
        label: `${t.title}  (${t.steps} steps)`,
        click: () => conductor.startTutorial(t.id)
      }))
    : [{ label: 'No tutorials found in customize/tutorials', enabled: false }]

  const template: MenuItemConstructorOptions[] = [
    { label: 'Ask Little Guy...', accelerator: settings.hotkeys.openChat, click: actions.openChat },
    { label: 'Tutorials', submenu: tutorialItems },
    { label: 'Stop guiding', accelerator: settings.hotkeys.stop, click: () => conductor.stop() },
    { type: 'separator' },
    {
      label: 'Connections',
      submenu: [
        { label: 'Test connections', click: () => conductor.testConnections() },
        { label: 'New topic (forget this conversation)', click: () => conductor.resetConversation() },
        { type: 'separator' },
        { label: 'Sign in with ChatGPT (use my plan)', click: () => conductor.signInChatGPT() },
        { label: 'Sign out of ChatGPT', click: () => conductor.signOutChatGPT() },
        { type: 'separator' },
        { label: 'Edit connections.jsonc', click: () => void shell.openPath(join(paths.customize, 'connections.jsonc')) },
        { label: 'Edit context.md (about you)', click: () => void shell.openPath(join(paths.customize, 'context.md')) },
        { label: 'Edit keys and URLs (agent/.env)', click: () => void shell.openPath(join(paths.agent, '.env')) }
      ]
    },
    {
      label: 'Customize',
      submenu: [
        { label: 'Open customize folder', click: () => void shell.openPath(paths.customize) },
        { label: 'Edit settings.jsonc', click: () => void shell.openPath(join(paths.customize, 'settings.jsonc')) },
        { label: 'Preview pet animations', click: actions.previewPet },
        { label: 'Reload everything', click: actions.reload }
      ]
    },
    {
      label: 'Testing',
      submenu: [
        { label: 'Point at my cursor (DPI test)', accelerator: settings.hotkeys.pointAtCursor, click: () => conductor.pointAtCursor() },
        { label: 'List what I can see in the app', click: () => void conductor.dumpElements() },
        { label: 'Toggle debug HUD', click: actions.toggleHud },
        { label: 'Open log file', click: () => void shell.openPath(join(paths.logs, 'little-guy.log')) },
        {
          label: 'Open DevTools (overlay)',
          click: () => BrowserWindow.getAllWindows()[0]?.webContents.openDevTools({ mode: 'detach' })
        }
      ]
    },
    { type: 'separator' },
    { label: 'Quit Little Guy', click: () => app.quit() }
  ]
  return Menu.buildFromTemplate(template)
}
