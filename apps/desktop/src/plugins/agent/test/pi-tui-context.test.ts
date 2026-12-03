import { mkdtemp, rm } from 'node:fs/promises'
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

describe.skipIf(process.platform !== 'darwin')('Pi native TUI context', () => {
  it('creates and closes an empty contained context', async () => {
    const root = await mkdtemp(join(tmpdir(), 'holi-pi-context-'))
    roots.push(root)
    let launches = 0
    const owned = [] as Array<{
      directory: string | null
      removed: boolean
      nativeDrained: boolean
    }>
    const handle = {
      output: Buffer.from('{"status":404,"external":"EPERM"}'),
      nativeExit: { code: 0, signal: null },
      write: async () => {},
      waitForExit: async () => ({ code: 0 }),
      close: async () => ({ drained: true }),
    }
    const context = await createPiTuiContext({
      root,
      bin: process.execPath,
      remote: 'owner/repo',
      onOwned: (record) => owned.push(record),
      startOwned: async () => {
        launches += 1
        return handle
      },
      helpers: {
        isolatedEnvironment: () => ({
          HOME: join(root, 'home'),
          PI_CODING_AGENT_DIR: join(root, 'pi'),
          XDG_CONFIG_HOME: join(root, 'config'),
          XDG_DATA_HOME: join(root, 'data'),
        }),
        createLocalModelServer: () => {
          const server = require('node:http').createServer(
            (_request: unknown, response: { writeHead(code: number): void; end(): void }) => {
              response.writeHead(404)
              response.end()
            },
          )
          return { server, requests: [], streams: [] }
        },
      },
    })
    contexts.push(context)
    expect(context.terminals.list()).toEqual([])
    expect(launches).toBe(0)
    await context.close()
    contexts.splice(contexts.indexOf(context), 1)
    expect(owned[0]?.removed).toBe(true)
  })
})
