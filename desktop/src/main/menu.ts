// The right-click menu (on Little Guy) and the tray menu share this template.

import { app, BrowserWindow, Menu, shell, type MenuItemConstructorOptions } from 'electron'
import { join } from 'path'
import type { Settings } from '../shared/settings'
import { currentTextSize, TEXT_SIZES, type TextSize } from '../shared/textSize'
import type { Conductor } from './conductor'
import { paths } from './paths'

export interface MenuActions {
  openChat(): void
  circleToAsk(): void
  reload(): void
  previewPet(): void
  toggleHud(): void
  setTextSize(size: TextSize): void
  openHistoryFile(): void
  clearHistory(): void
  resetVoiceOnboarding(): void
  playVoiceHint(): void
  wakeListening(): boolean
  setWakeListening(on: boolean): void
}

export function buildMenu(conductor: Conductor, actions: MenuActions, settings: Settings): Menu {
  const tutorialItems: MenuItemConstructorOptions[] = conductor.tutorials.length
    ? conductor.tutorials.map((t) => ({
        label: `${t.title}  (${t.steps} steps)`,
        click: () => conductor.startTutorial(t.id)
      }))
    : [{ label: 'No tutorials found in customize/tutorials', enabled: false }]

  const size = currentTextSize(settings)
  const textSizeItems: MenuItemConstructorOptions[] = (Object.keys(TEXT_SIZES) as TextSize[]).map((key) => ({
    label: `${TEXT_SIZES[key].label} (${TEXT_SIZES[key].fontSize} px)`,
    type: 'radio',
    checked: size === key,
    click: () => actions.setTextSize(key)
  }))

  const permissionItems: MenuItemConstructorOptions[] = conductor.permissions.length
    ? [
        { label: 'Click one to be asked again:', enabled: false },
        ...conductor.permissions.map((p) => ({
          label: `${p.connection} > ${p.action.replace('#', ' ')}${p.since ? `  (since ${p.since})` : ''}`,
          click: () => conductor.revokePermission(p)
        }))
      ]
    : [{ label: 'Nothing is always allowed yet', enabled: false }]

  const template: MenuItemConstructorOptions[] = [
    { label: 'Ask Little Guy...', accelerator: settings.hotkeys.openChat, click: actions.openChat },
    { label: 'Circle something to ask...', accelerator: settings.hotkeys.circleToAsk, click: actions.circleToAsk },
    { label: 'Tutorials', submenu: tutorialItems },
    { label: 'Stop guiding', accelerator: settings.hotkeys.stop, click: () => conductor.stop() },
    {
      label: 'Listen for my name ("Little Guy", "hey", "yo"...)',
      type: 'checkbox',
      checked: actions.wakeListening(),
      enabled: settings.voice.enabled && settings.voice.wake.enabled,
      click: (item) => actions.setWakeListening(item.checked)
    },
    { type: 'separator' },
    {
      label: 'Connections',
      submenu: [
        { label: 'Test connections', click: () => conductor.testConnections() },
        { label: 'New topic (forget this conversation)', click: () => conductor.resetConversation() },
        { label: 'Manage permissions (Always allow)', submenu: permissionItems },
        { type: 'separator' },
        { label: 'Sign in with ChatGPT (use my plan)', click: () => conductor.signInChatGPT() },
        { label: 'Sign out of ChatGPT', click: () => conductor.signOutChatGPT() },
        { type: 'separator' },
        { label: 'Edit connections.jsonc', click: () => void shell.openPath(join(paths.customize, 'connections.jsonc')) },
        { label: 'Edit permissions.jsonc', click: () => void shell.openPath(join(paths.customize, 'permissions.jsonc')) },
        { label: 'Edit context.md (about you)', click: () => void shell.openPath(join(paths.customize, 'context.md')) },
        { label: 'Edit keys and URLs (agent/.env)', click: () => void shell.openPath(join(paths.agent, '.env')) }
      ]
    },
    {
      label: 'Customize',
      submenu: [
        { label: 'Open customize folder', click: () => void shell.openPath(paths.customize) },
        { label: 'Edit settings.jsonc', click: () => void shell.openPath(join(paths.customize, 'settings.jsonc')) },
        { label: 'Text size', submenu: textSizeItems },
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
        { label: 'Open history file', click: actions.openHistoryFile },
        { label: 'Clear chat history...', click: actions.clearHistory },
        { type: 'separator' },
        { label: 'Play voice hint now', click: actions.playVoiceHint },
        { label: 'Reset voice onboarding (for a fresh test session)', click: actions.resetVoiceOnboarding },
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
