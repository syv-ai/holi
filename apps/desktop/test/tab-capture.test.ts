import { beforeEach, describe, expect, it, vi } from 'vitest'

const { handlers, ipcMain } = vi.hoisted(() => {
  const handlers = new Map<string, (...args: any[]) => void>()
  return {
    handlers,
    ipcMain: {
      on: vi.fn((name: string, handler: (...args: any[]) => void) => handlers.set(name, handler)),
      removeListener: vi.fn((name: string) => handlers.delete(name)),
    },
  }
})
vi.mock('electron', () => ({ ipcMain }))

import { captureTab } from '../src/main/tab-capture'

function fixture() {
  let reportRequest!: (request: { id: string; remote: string; path: string }) => void
  const request = new Promise<{ id: string; remote: string; path: string }>((resolve) => {
    reportRequest = resolve
  })
  const image = { isEmpty: () => false, toPNG: () => new Uint8Array([1, 2, 3]) }
  const contents = {
    send: vi.fn((_channel: string, message: { id: string; remote: string; path: string }) =>
      reportRequest(message),
    ),
    getZoomFactor: () => 1,
    capturePage: vi.fn(async () => image),
  }
  const win = { webContents: contents } as never
  const authorize = (event: { sender: object }) => event.sender === contents
  return { contents, request, win, authorize }
}

const rectangle = { x: 1, y: 2, width: 30, height: 40 }

describe('captureTab', () => {
  beforeEach(() => handlers.clear())

  it('locates the requested vault and refuses a response from an unauthorized sender', async () => {
    const f = fixture()
    const capture = captureTab(
      f.win,
      'ada/notes',
      'note.md',
      Promise.resolve(),
      f.authorize,
      () => true,
    )
    const request = await f.request
    expect(request).toMatchObject({ remote: 'ada/notes', path: 'note.md' })
    const answer = { id: request.id, rect: rectangle }
    handlers.get('vault:located')?.({ sender: {} }, answer)
    expect(f.contents.capturePage).not.toHaveBeenCalled()
    handlers.get('vault:located')?.({ sender: f.contents }, answer)
    await expect(capture).resolves.toEqual(new Uint8Array([1, 2, 3]))
  })

  it('refuses a stale capture after the page capture settles', async () => {
    const f = fixture()
    let displayed = true
    let beganCapture!: (release: () => void) => void
    const captureStarted = new Promise<() => void>((resolve) => {
      beganCapture = resolve
    })
    f.contents.capturePage.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          beganCapture(() => resolve({ isEmpty: () => false, toPNG: () => new Uint8Array([1]) }))
        }),
    )
    const capture = captureTab(
      f.win,
      'ada/notes',
      'note.md',
      Promise.resolve(),
      f.authorize,
      () => displayed,
    )
    const request = await f.request
    handlers.get('vault:located')?.({ sender: f.contents }, { id: request.id, rect: rectangle })
    const release = await captureStarted
    displayed = false
    release()
    await expect(capture).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })
})
