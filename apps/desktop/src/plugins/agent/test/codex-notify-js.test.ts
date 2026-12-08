import { spawn } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { NOTIFY_JS, NOTIFY_SCRIPT } from '../main/codex'
import { bridgeLines, writeVaultEnv } from '../../../../test/helpers/bridge-env'

interface Seen {
  method?: string
  url?: string
  type?: string
  body: string
}

const GENERATION = 'a'.repeat(32)
const TOKEN = '0123abcdef'
const PAYLOAD = JSON.stringify({
  type: 'agent-turn-complete',
  'thread-id': '123e4567-e89b-42d3-a456-426614174000',
  cwd: 'C:\\Users\\ada\\vault',
  'input-messages': ['it\'s a *.md "quote" C:\\x\\\\y'],
})

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const undo of cleanups.splice(0)) await undo()
})

async function listen(
  answer = true,
): Promise<{ port: number; seen: Seen[]; close: () => Promise<void> }> {
  const seen: Seen[] = []
  const server: Server = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')))
    req.on('end', () => {
      seen.push({
        method: req.method,
        url: req.url,
        type: req.headers['content-type'],
        body,
      })
      if (!answer) return
      res.statusCode = 204
      res.end()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const close = () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections()
      server.close(() => resolve())
    })
  cleanups.push(close)
  return { port: (server.address() as AddressInfo).port, seen, close }
}

async function vault(text: string | null): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'holi-notify-js-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  await writeVaultEnv(root, text)
  return root
}

/** The two hooks, which must do the same: Windows' on Node, and the shell one
 *  macOS and Linux run (Windows has no `sh` that carries the JSON intact). */
const HOOKS: [string, string[]][] = [
  ['the Windows notify hook', [process.execPath, '-e', NOTIFY_JS]],
  ...(process.platform === 'win32'
    ? []
    : [
        ['the shell notify hook', ['sh', '-c', NOTIFY_SCRIPT, 'holi-notify']] as [string, string[]],
      ]),
]

let hook: string[] = []

/** Run the hook as Codex would: its command, the turn JSON as the last argument. */
function run(env: Record<string, string>, args: string[] = [PAYLOAD]) {
  return new Promise<{ code: number | null; stdout: string; ms: number }>((resolve, reject) => {
    const started = Date.now()
    const child = spawn(hook[0]!, [...hook.slice(1), ...args], {
      env: { PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')))
    child.stderr.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')))
    child.once('error', reject)
    child.once('close', (code) => resolve({ code, stdout, ms: Date.now() - started }))
  })
}

const session = (root: string) => ({
  HOLI_AGENT_SESSION: 'p123456789abc',
  HOLI_AGENT_GENERATION: GENERATION,
  HOLI_AGENT_VAULT_ROOT: root,
})

describe.each(HOOKS)('%s', (_name, command) => {
  beforeEach(() => {
    hook = command
  })

  it('posts the turn JSON, unchanged, to the bridge with its session', async () => {
    const { port, seen } = await listen()
    const root = await vault(bridgeLines(port, TOKEN))
    const result = await run(session(root))
    expect(result).toMatchObject({ code: 0, stdout: '' })
    expect(seen).toEqual([
      {
        method: 'POST',
        url: `/codex/turn-end?t=${TOKEN}&session=p123456789abc&generation=${GENERATION}`,
        type: 'application/json',
        body: PAYLOAD,
      },
    ])
  })

  it('reads the first line of each key, and the value after the first =', async () => {
    const { port, seen } = await listen()
    const root = await vault(
      `OTHER=1\nHOLI_BRIDGE_PORT=${port}\nHOLI_BRIDGE_TOKEN=${TOKEN}\nHOLI_BRIDGE_PORT=1\nHOLI_BRIDGE_TOKEN=ff\n`,
    )
    await run(session(root))
    expect(seen.map((s) => s.url)).toEqual([
      `/codex/turn-end?t=${TOKEN}&session=p123456789abc&generation=${GENERATION}`,
    ])
  })

  it('posts an empty body when Codex gave no argument', async () => {
    const { port, seen } = await listen()
    const root = await vault(bridgeLines(port, TOKEN))
    expect((await run(session(root), [])).code).toBe(0)
    expect(seen.map((s) => s.body)).toEqual([''])
  })

  describe('does nothing, quietly, when', () => {
    const cases: [string, (port: number) => Promise<Record<string, string>>][] = [
      ['there is no session', async (port) => without(port, 'HOLI_AGENT_SESSION')],
      [
        'the session is not a pty session',
        async (port) => ({ ...(await ok(port)), HOLI_AGENT_SESSION: 'x123456789abc' }),
      ],
      [
        'the session has other characters',
        async (port) => ({ ...(await ok(port)), HOLI_AGENT_SESSION: 'p12;34' }),
      ],
      [
        'the vault root is empty',
        async (port) => ({ ...(await ok(port)), HOLI_AGENT_VAULT_ROOT: '' }),
      ],
      [
        'the folder is not a vault',
        async (port) => {
          const root = await mkdtemp(join(tmpdir(), 'holi-notify-js-'))
          cleanups.push(() => rm(root, { recursive: true, force: true }))
          return { ...(await ok(port)), HOLI_AGENT_VAULT_ROOT: root }
        },
      ],
      [
        'there is no env file',
        async (port) => {
          const root = await vault(null)
          return { ...(await ok(port)), HOLI_AGENT_VAULT_ROOT: root }
        },
      ],
      [
        'the token is not hex',
        async (port) => {
          const root = await vault(bridgeLines(port, 'xyz!'))
          return { ...(await ok(port)), HOLI_AGENT_VAULT_ROOT: root }
        },
      ],
      [
        'the port is empty',
        async (port) => {
          const root = await vault(`HOLI_BRIDGE_PORT=\nHOLI_BRIDGE_TOKEN=${TOKEN}\n`)
          return { ...(await ok(port)), HOLI_AGENT_VAULT_ROOT: root }
        },
      ],
    ]

    async function ok(port: number): Promise<Record<string, string>> {
      return session(await vault(bridgeLines(port, TOKEN)))
    }
    async function without(port: number, key: string): Promise<Record<string, string>> {
      const env = await ok(port)
      delete env[key]
      return env
    }

    it.each(cases)('%s', async (_name, make) => {
      const { port, seen } = await listen()
      const result = await run(await make(port))
      expect(result).toMatchObject({ code: 0, stdout: '' })
      expect(seen).toEqual([])
    })
  })

  it('exits 0 at once when nothing listens', async () => {
    const { port, close } = await listen()
    const root = await vault(bridgeLines(port, TOKEN))
    await close()
    const result = await run(session(root))
    expect(result).toMatchObject({ code: 0, stdout: '' })
    expect(result.ms).toBeLessThan(2500)
  })

  it('gives up after 2 s on a bridge that never answers', async () => {
    const { port, seen } = await listen(false)
    const root = await vault(bridgeLines(port, TOKEN))
    const result = await run(session(root))
    expect(result).toMatchObject({ code: 0, stdout: '' })
    expect(seen).toHaveLength(1)
    expect(result.ms).toBeGreaterThanOrEqual(1900)
    expect(result.ms).toBeLessThan(4000)
  })

  it('posts to the bridge itself, not to a proxy the environment names', async () => {
    const { port, seen } = await listen()
    const proxy = await listen()
    const root = await vault(bridgeLines(port, TOKEN))
    const result = await run({
      ...session(root),
      NODE_USE_ENV_PROXY: '1',
      HTTP_PROXY: `http://127.0.0.1:${proxy.port}`,
    })
    expect(result.code).toBe(0)
    expect(proxy.seen).toEqual([])
    expect(seen).toHaveLength(1)
  })
})
