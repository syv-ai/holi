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
  const sent: unknown[] = []
  const image = { isEmpty: () => false, toPNG: () => new Uint8Array([1, 2, 3]) }
  const contents = {
    send: vi.fn((_channel: string, message: unknown) => sent.push(message)),
    getZoomFactor: () => 1,
    capturePage: vi.fn(async () => image),
  }
  const win = { webContents: contents } as never
  const authorize = (event: { sender: object }) => event.sender === contents
  return { contents, sent, win, authorize }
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
    await Promise.resolve()
    const request = f.sent[0] as { id: string; remote: string; path: string }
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
    let release!: () => void
    f.contents.capturePage.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ isEmpty: () => false, toPNG: () => new Uint8Array([1]) })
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
    const rejected = expect(capture).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await Promise.resolve()
    const request = f.sent[0] as { id: string }
    handlers.get('vault:located')?.({ sender: f.contents }, { id: request.id, rect: rectangle })
    await Promise.resolve()
    await Promise.resolve()
    displayed = false
    release()
    await rejected
  })
})
