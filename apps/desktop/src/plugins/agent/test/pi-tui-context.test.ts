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

async function fixture({ external = 'EPERM', drained = true } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'holi-pi-context-test-'))
  roots.push(root)
  let finish!: () => void
  const exited = new Promise<void>((resolve) => {
    finish = resolve
  })
  let nativeExit: { code: number; signal: null } | undefined
  let output = Buffer.from('Trust project folder?')
  let providerStarted = false
  const handle = {
    get output() {
      return output
    },
    get nativeExit() {
      return nativeExit
    },
    async write(text: string) {
      if (text === '\x1b') output = Buffer.from('Project trust denied')
    },
    waitForExit: () => exited,
    async close() {
      nativeExit = { code: 0, signal: null }
      finish()
      return { drained }
    },
  }
  const server = createServer((_request, response) => response.writeHead(404).end())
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
          waitForExit: async () => ({ code: 0, signal: null }),
          close: async () => ({ drained: true }),
        }
      providerStarted = true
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
    await f.context.close()
    await expect(stat(f.directory)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(f.server.listening).toBe(false)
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
    const f = await fixture({ drained: false })
    expect(
      await f.context.terminals.attach(
        f.opened.id,
        () => true,
        () => {},
      ),
    ).not.toBeNull()
    await expect(f.context.close()).rejects.toThrow()
    expect((await stat(f.directory)).isDirectory()).toBe(true)
    expect(f.server.listening).toBe(false)
  })
})
