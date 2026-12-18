import { app, BrowserWindow, ipcMain, session } from 'electron'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const root = process.env.HOLI_1169_ROOT!
const evidence = process.env.HOLI_1169_EVIDENCE!
for (const name of ['profile', 'session', 'app-data'])
  mkdirSync(join(root, name), { recursive: true })
app.setName('Holi historical Claude replay')
app.setPath('appData', join(root, 'app-data'))
app.setPath('userData', join(root, 'profile'))
app.setPath('sessionData', join(root, 'session'))
app.enableSandbox()
const payload = JSON.parse(readFileSync(join(root, 'replay.json'), 'utf8'))
const allowed = new Set([
  'https://example.invalid/holi-1169-recovery',
  'https://code.claude.com/docs/en/permission-modes',
  'https://code.claude.com/docs/en/overview',
])
const opened: string[] = []
const rejected: string[] = []
let crashed = false
let closed = false
let windowsCreated = 0
let window: BrowserWindow
const preferences: Electron.WebPreferences = {
  preload: join(root, 'preload.cjs'),
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  webSecurity: true,
}
const audit = () => ({
  opened,
  rejected,
  crashed,
  closed,
  windowsCreated,
  liveWindows: BrowserWindow.getAllWindows().length,
  electron: process.versions.electron,
  chromium: process.versions.chrome,
  sandbox: preferences?.sandbox,
  contextIsolation: preferences?.contextIsolation,
  nodeIntegration: preferences?.nodeIntegration,
  userData: app.getPath('userData'),
  sessionData: app.getPath('sessionData'),
})
app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', (event) => event.preventDefault())
  contents.on('will-redirect', (event) => event.preventDefault())
})
app.on('window-all-closed', () => app.quit())
app.on('will-quit', () =>
  writeFileSync(join(evidence, 'electron-audit.json'), JSON.stringify(audit(), null, 2)),
)
ipcMain.handle('claude-replay:captures', (event) => {
  if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame)
    throw new Error('Unowned sender')
  return payload
})
ipcMain.handle('claude-replay:external', (event, url: unknown) => {
  if (
    event.sender !== window.webContents ||
    event.senderFrame !== window.webContents.mainFrame ||
    typeof url !== 'string' ||
    !allowed.has(url)
  ) {
    rejected.push(String(url))
    throw new Error('External URL refused')
  }
  opened.push(url)
})
void app.whenReady().then(async () => {
  const isolated = session.defaultSession
  isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  isolated.setPermissionCheckHandler(() => false)
  isolated.setDevicePermissionHandler(() => false)
  isolated.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*', 'ftp://*/*'] },
    (_details, callback) => callback({ cancel: true }),
  )
  isolated.on('will-download', (event, item) => {
    event.preventDefault()
    item.cancel()
  })
  window = new BrowserWindow({
    width: 1400,
    height: 1000,
    show: true,
    webPreferences: preferences,
  })
  windowsCreated++
  window.on('closed', () => {
    closed = true
  })
  window.webContents.on('render-process-gone', () => {
    crashed = true
    app.exit(1)
  })
  await window.loadFile(join(root, 'renderer/index.html'))
})
