import { app, Menu, type BrowserWindow, type MenuItemConstructorOptions } from 'electron'

const TEST_ONBOARDING_CHANNEL = 'dev:test-onboarding'

const MENU_COMMAND_CHANNEL = 'menu:command'

function fileMenu(getWindow: () => BrowserWindow | null): MenuItemConstructorOptions {
  const isMac = process.platform === 'darwin'
  return {
    label: 'File',
    submenu: [
      {
        label: 'Close Tab',
        accelerator: 'CmdOrCtrl+W',
        click: () => getWindow()?.webContents.send(MENU_COMMAND_CHANNEL, 'tab.close'),
      },
      { type: 'separator' },
      { role: 'close', accelerator: 'CmdOrCtrl+Shift+W' },
      ...(isMac ? [] : [{ type: 'separator' as const }, { role: 'quit' as const }]),
    ],
  }
}

function developerMenu(getWindow: () => BrowserWindow | null): MenuItemConstructorOptions {
  return {
    label: 'Developer',
    submenu: [
      {
        label: 'Test onboarding',
        click: () => getWindow()?.webContents.send(TEST_ONBOARDING_CHANNEL),
      },
      { type: 'separator' },
      { role: 'reload', accelerator: 'CmdOrCtrl+Shift+R' },
      { role: 'forceReload' },
      { role: 'toggleDevTools' },
    ],
  }
}

export function installAppMenu(getWindow: () => BrowserWindow | null): void {
  const isMac = process.platform === 'darwin'

  const template: MenuItemConstructorOptions[] = [
    ...(isMac ? [{ role: 'appMenu' as const }] : []),
    fileMenu(getWindow),
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        {
          label: 'Refresh document',
          accelerator: 'CmdOrCtrl+R',
          click: () => getWindow()?.webContents.send(MENU_COMMAND_CHANNEL, 'document.reload'),
        },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
    ...(app.isPackaged ? [] : [developerMenu(getWindow)]),
  ]

  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
