import { randomUUID } from 'node:crypto'
import { ipcMain, type BrowserWindow, type IpcMainEvent } from 'electron'
import { CapabilityError } from './capabilities/error'

const LOCATE_TIMEOUT_MS = 12_000

interface Rect {
  x: number
  y: number
  width: number
  height: number
}

const isRect = (r: unknown): r is Rect =>
  typeof r === 'object' &&
  r !== null &&
  ['x', 'y', 'width', 'height'].every((k) => Number.isFinite((r as Record<string, unknown>)[k]))

function assertCurrent(current: () => boolean): void {
  if (!current())
    throw new CapabilityError('FORBIDDEN', 'The requested vault is no longer displayed.')
}

function locate(
  win: BrowserWindow,
  remote: string,
  path: string,
  authorizeSender: (event: IpcMainEvent) => boolean,
  current: () => boolean,
): Promise<Rect> {
  const contents = win.webContents
  const id = randomUUID()
  return new Promise((resolve, reject) => {
    const done = (): void => {
      clearTimeout(timer)
      ipcMain.removeListener('vault:located', onAnswer)
    }
    const onAnswer = (event: IpcMainEvent, answer: unknown): void => {
      if (!authorizeSender(event) || event.sender !== contents) return
      const a = answer as { id?: unknown; rect?: unknown; error?: unknown } | null
      if (a === null || typeof a !== 'object' || a.id !== id) return
      done()
      try {
        assertCurrent(current)
        if (isRect(a.rect)) resolve(a.rect)
        else reject(new CapabilityError('UNAVAILABLE', String(a.error ?? 'no such tab')))
      } catch (error) {
        reject(error)
      }
    }
    const timer = setTimeout(() => {
      done()
      reject(new CapabilityError('UNAVAILABLE', 'Holi did not answer in time'))
    }, LOCATE_TIMEOUT_MS)
    ipcMain.on('vault:located', onAnswer)
    contents.send('vault:locate', { id, remote, path })
  })
}

export async function captureTab(
  win: BrowserWindow,
  remote: string,
  path: string,
  ready: Promise<void>,
  authorizeSender: (event: IpcMainEvent) => boolean,
  current: () => boolean,
): Promise<Uint8Array> {
  const contents = win.webContents
  assertCurrent(current)
  let timer: NodeJS.Timeout | undefined
  await Promise.race([ready, new Promise<void>((r) => (timer = setTimeout(r, LOCATE_TIMEOUT_MS)))])
  clearTimeout(timer)
  assertCurrent(current)
  const rect = await locate(win, remote, path, authorizeSender, current)
  assertCurrent(current)
  const zoom = contents.getZoomFactor()
  const image = await contents.capturePage({
    x: Math.round(rect.x * zoom),
    y: Math.round(rect.y * zoom),
    width: Math.round(rect.width * zoom),
    height: Math.round(rect.height * zoom),
  })
  assertCurrent(current)
  if (image.isEmpty()) throw new CapabilityError('UNAVAILABLE', 'Holi drew nothing to capture')
  const png = image.toPNG()
  assertCurrent(current)
  return png
}
