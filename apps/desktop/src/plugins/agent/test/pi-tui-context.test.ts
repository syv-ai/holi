import { createServer } from 'node:http'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createPiTuiContext } from './fixtures/pi-tui-context'

const contexts: Array<{ close(): Promise<void> }> = []
const roots: string[] = []
afterEach(async () => {
  for (const context of contexts.splice(0)) await context.close().catch(() => {})
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function fixture({
  external = 'EPERM',
  drained = true,
  held = false,
  heldStream = false,
} = {}) {
  const root = await mkdtemp(join(tmpdir(), 'holi-pi-context-test-'))
  roots.push(root)
  let output = Buffer.from('Trust project folder?')
  let providerStarted = false
  let release!: () => void, acquired!: () => void
  const acquisition = new Promise<void>((resolve) => {
    release = resolve
  })
  const acquiring = new Promise<void>((resolve) => {
    acquired = resolve
  })
  const handle = {
    get output() {
      return output
    },
    async write(text: string) {
      if (text === '\x1b') output = Buffer.from('Project trust denied')
    },
    async resize(columns: number, rows: number) {
      return { columns, rows }
    },
    waitForExit: () => new Promise<void>(() => {}),
    async close() {
      return { drained }
    },
  }
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    if (heldStream) response.write('data: held\n\n')
    else response.end()
  })
  const context = await createPiTuiContext({
    root,
    bin: process.execPath,
    remote: 'fixture/pi-lifetime',
    onOwned: () => {},
    helpers: {
      isolatedEnvironment: ({ home, root: directory, profile }) => ({
        HOME: home,
        PI_CODING_AGENT_DIR: profile,
        XDG_CONFIG_HOME: join(directory, 'config'),
        XDG_DATA_HOME: join(directory, 'data'),
      }),
      createLocalModelServer: () => ({ server, requests: [], streams: [] }),
    },
    startOwned: async (options) => {
      if ((options.args as string[]).includes('-e'))
        return {
          output: Buffer.from(JSON.stringify({ status: 404, external })),
          nativeExit: { code: 0, signal: null },
          write: async () => {},
          resize: async (columns: number, rows: number) => ({ columns, rows }),
          waitForExit: async () => ({ code: 0, signal: null }),
          close: async () => ({ drained: true }),
        }
      providerStarted = true
      acquired()
      if (held) await acquisition
      return handle
    },
  })
  contexts.push(context)
  const opened = context.terminals.open({
    remote: 'fixture/pi-lifetime',
    cwd: join(context.snapshot().directory, 'vault'),
    command: { bin: process.execPath, args: [], env: {} },
    notInstalled: 'Unavailable',
    lease: () => true,
  })
  if (!opened.ok) throw new Error(opened.message)
  return {
    context,
    opened,
    directory: context.snapshot().directory,
    server,
    providerStarted: () => providerStarted,
    acquiring,
    release,
  }
}

describe.skipIf(process.platform !== 'darwin')('Pi native context lifetime', () => {
  it('refuses usable native input when containment is not proven', async () => {
    const f = await fixture({ external: 'CONNECTED' })
    await expect(
      f.context.terminals.attach(
        f.opened.id,
        () => true,
        () => {},
      ),
    ).rejects.toThrow()
    expect(f.providerStarted()).toBe(false)
    await expect(f.context.close()).rejects.toThrow()
    expect(f.server.listening).toBe(false)
  })
  it('can stop a terminal and launch another before closing the context', async () => {
    const f = await fixture()
    const first = await f.context.terminals.attach(
      f.opened.id,
      () => true,
      () => {},
    )
    expect(first).not.toBeNull()
    await f.context.terminals.close(f.opened.id)
    const reopened = f.context.terminals.open({
      remote: 'fixture/pi-lifetime',
      cwd: join(f.directory, 'vault'),
      command: { bin: process.execPath, args: [], env: {} },
      notInstalled: 'Unavailable',
      lease: () => true,
    })
    expect(reopened.ok).toBe(true)
    if (!reopened.ok) return
    expect(
      await f.context.terminals.attach(
        reopened.id,
        () => true,
        () => {},
      ),
    ).not.toBeNull()
    await f.context.close()
  })
  it('drains an active owned terminal and closes its model before removing the context', async () => {
    const f = await fixture()
    expect(
      await f.context.terminals.attach(
        f.opened.id,
        () => true,
        () => {},
      ),
    ).not.toBeNull()
    await f.context.close()
    await expect(stat(f.directory)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(f.server.listening).toBe(false)
    expect(f.context.terminals.list()).toEqual([])
  })
  it('retains the owned directory when native drainage is unconfirmed', async () => {
    const f = await fixture({ drained: false, heldStream: true })
    expect(
      await f.context.terminals.attach(
        f.opened.id,
        () => true,
        () => {},
      ),
    ).not.toBeNull()
    const address = f.server.address()
    if (!address || typeof address === 'string') throw new Error('Fixture server not listening')
    const response = await fetch('http://127.0.0.1:' + address.port)
    const reader = response.body!.getReader()
    await reader.read()
    await expect(f.context.close()).rejects.toThrow()
    await expect(reader.read()).rejects.toThrow()
    expect((await stat(f.directory)).isDirectory()).toBe(true)
    expect(f.server.listening).toBe(false)
  })
  it('joins pending native acquisition and refuses later terminal admission', async () => {
    const f = await fixture({ held: true })
    await f.acquiring
    const closing = f.context.close()
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect((await stat(f.directory)).isDirectory()).toBe(true)
    const late = f.context.terminals.open({
      remote: 'fixture/pi-lifetime',
      cwd: join(f.directory, 'vault'),
      command: null,
      notInstalled: 'Unavailable',
      lease: () => true,
    })
    expect(late.ok).toBe(false)
    f.release()
    await closing
    await expect(stat(f.directory)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(f.context.terminals.list()).toEqual([])
  })
})
