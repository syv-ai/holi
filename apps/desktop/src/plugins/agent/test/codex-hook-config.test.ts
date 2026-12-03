import { execSync, spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { reconcileCodexSessionStart } from '../main/codex/hook-config'
import { registerCodexRoutes } from '../main/codex'
import { createBridgeServer } from '../../../main/bridge/server'
import { SCRATCHPAD_PATH } from '@holi/shared'

async function vault(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'holi-codex-hooks-'))
  await mkdir(join(root, '.holi'), { recursive: true })
  await writeFile(join(root, '.holi', 'vault'), 'vault\n')
  return root
}

describe('vault-local Codex SessionStart hook reconciliation', () => {
  it('preserves unrelated config and is idempotent', async () => {
    const root = await vault()
    try {
      const configPath = join(root, '.codex', 'hooks.json')
      await mkdir(join(root, '.codex'), { recursive: true })
      const initial = {
        custom: { retained: true },
        hooks: {
          OtherEvent: [{ hooks: [{ type: 'command', command: 'echo other' }] }],
          SessionStart: [
            { matcher: 'startup', hooks: [{ type: 'command', command: 'echo user' }] },
          ],
        },
      }
      await writeFile(configPath, JSON.stringify(initial))
      await reconcileCodexSessionStart(root)
      const first = await readFile(configPath, 'utf8')
      await reconcileCodexSessionStart(root)
      expect(await readFile(configPath, 'utf8')).toBe(first)
      const parsed = JSON.parse(first)
      expect(parsed.custom).toEqual(initial.custom)
      expect(parsed.hooks.OtherEvent).toEqual(initial.hooks.OtherEvent)
      expect(parsed.hooks.SessionStart[0]).toEqual(initial.hooks.SessionStart[0])
      expect(parsed.hooks.SessionStart[1].hooks).toHaveLength(1)
      expect(parsed.hooks.SessionStart[1].hooks[0]).toMatchObject({
        type: 'command',
        command: expect.any(String),
        commandWindows: expect.any(String),
      })
      const guidance = parsed.hooks.SessionStart[2].hooks[0]
      const output = JSON.parse(execSync(guidance.command, { encoding: 'utf8' }))
      expect(output.hookSpecificOutput).toMatchObject({
        hookEventName: 'SessionStart',
        additionalContext: expect.stringContaining(SCRATCHPAD_PATH),
      })
      expect(guidance.commandWindows).toBe(guidance.command)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('uses one config for original and canonical vault root spellings', async () => {
    const root = await vault()
    try {
      await reconcileCodexSessionStart(root)
      const path = join(root, '.codex/hooks.json')
      const installed = await readFile(path, 'utf8')
      await reconcileCodexSessionStart(await realpath(root))
      expect(await readFile(path, 'utf8')).toBe(installed)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('upgrades an existing Holi command while preserving its handler fields', async () => {
    const root = await vault()
    try {
      await mkdir(join(root, '.codex'), { recursive: true })
      const path = join(root, '.codex', 'hooks.json')
      await reconcileCodexSessionStart(root)
      const installed = JSON.parse(await readFile(path, 'utf8'))
      const handler = installed.hooks.SessionStart[0].hooks[0]
      const command = handler.command
      await writeFile(
        path,
        JSON.stringify({
          ...installed,
          hooks: {
            ...installed.hooks,
            SessionStart: [
              { hooks: [{ ...handler, commandWindows: undefined, timeout: 4, custom: true }] },
            ],
          },
        }),
      )
      await reconcileCodexSessionStart(root)
      const upgraded = JSON.parse(await readFile(path, 'utf8')).hooks.SessionStart[0].hooks[0]
      expect(upgraded).toMatchObject({ type: 'command', command, timeout: 4, custom: true })
      expect(upgraded.commandWindows).toBe(handler.commandWindows)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it.each(['commandWindows', 'command_windows'])(
    'preserves a customized %s override',
    async (key) => {
      const root = await vault()
      try {
        await reconcileCodexSessionStart(root)
        const path = join(root, '.codex/hooks.json')
        const installed = JSON.parse(await readFile(path, 'utf8'))
        const handler = installed.hooks.SessionStart[0].hooks[0]
        delete handler.commandWindows
        handler[key] = 'custom hook'
        const custom = JSON.stringify(installed)
        await writeFile(path, custom)
        await reconcileCodexSessionStart(root)
        expect(await readFile(path, 'utf8')).toBe(custom)
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    },
  )

  it('forwards authorized stdin through the installed platform handler', async () => {
    const root = await vault()
    const starts: unknown[] = []
    const server = createBridgeServer({ log: () => {} })
    registerCodexRoutes(server, {
      onSessionStart: (...args) => void starts.push(args),
      onTurnComplete: () => {
        throw new Error('Unexpected completion')
      },
      onTurn: () => {
        throw new Error('Unexpected legacy callback')
      },
    })
    try {
      await server.start()
      const token = server.tokenForVault('owner/repo')
      await mkdir(join(root, '.holi/state'), { recursive: true })
      await writeFile(
        join(root, '.holi/state/bridge.local.env'),
        `HOLI_BRIDGE_PORT=${server.port()}\nHOLI_BRIDGE_TOKEN=${token}\n`,
      )
      await reconcileCodexSessionStart(root)
      const installed = JSON.parse(await readFile(join(root, '.codex/hooks.json'), 'utf8'))
      const handler = installed.hooks.SessionStart[0].hooks[0]
      const windows = process.platform === 'win32'
      const command = windows ? handler.commandWindows : handler.command
      const conversation = '123e4567-e89b-42d3-a456-426614174000'
      const event = JSON.stringify({
        hook_event_name: 'SessionStart',
        session_id: conversation,
        source: 'startup',
        cwd: root + '/ø',
      })
      for (const generation of ['a'.repeat(32), 'invalid']) {
        const child = spawn(
          windows ? 'cmd.exe' : 'sh',
          windows ? ['/C', `"${command}"`] : ['-c', command],
          {
            cwd: root,
            env: {
              ...process.env,
              HOLI_AGENT_SESSION: 'p123456789abc',
              HOLI_AGENT_GENERATION: generation,
              HOLI_AGENT_VAULT_ROOT: root,
            },
            stdio: ['pipe', 'ignore', 'ignore'],
            windowsVerbatimArguments: windows,
            timeout: 10000,
          },
        )
        await new Promise<void>((resolve, reject) => {
          child.once('error', reject)
          child.stdin.once('error', reject)
          child.once('close', (code) =>
            code === 0 ? resolve() : reject(new Error(`hook exited ${code}`)),
          )
          child.stdin.end(event)
        })
      }
      expect(starts).toEqual([['owner/repo', 'p123456789abc', 'a'.repeat(32), conversation]])
    } finally {
      await server.stop()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('emits only complete successful context from the generated POSIX hook', async () => {
    if (process.platform === 'win32') return
    const root = await vault()
    const received: string[] = []
    let mode: 'success' | 'denial' | 'partial' = 'success'
    const server = createServer((request, response) => {
      let body = ''
      request.setEncoding('utf8')
      request.on('data', (chunk: string) => (body += chunk))
      request.on('end', () => {
        received.push(body)
        if (mode === 'denial') {
          response.writeHead(403).end('denied')
        } else if (mode === 'partial') {
          response.writeHead(200, { 'content-length': '100' })
          response.write('{"context":"partial')
          response.destroy()
        } else {
          response.writeHead(200, { 'content-type': 'application/json' })
          response.end('{"context":"line one\\nline two; \\\"quoted\\\""}')
        }
      })
    })
    try {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('No loopback address')
      const token = 'a'.repeat(32)
      await mkdir(join(root, '.holi/state'), { recursive: true })
      await writeFile(
        join(root, '.holi/state/bridge.local.env'),
        `HOLI_BRIDGE_PORT=${address.port}\nHOLI_BRIDGE_TOKEN=${token}\n`,
      )
      await reconcileCodexSessionStart(root)
      const installed = JSON.parse(await readFile(join(root, '.codex/hooks.json'), 'utf8'))
      const command = installed.hooks.SessionStart[0].hooks[0].command as string
      const invoke = async (): Promise<string> => {
        const child = spawn('sh', ['-c', command], {
          cwd: root,
          env: {
            ...process.env,
            HOLI_AGENT_SESSION: 'p123456789abc',
            HOLI_AGENT_GENERATION: 'b'.repeat(32),
            HOLI_AGENT_VAULT_ROOT: root,
          },
          stdio: ['pipe', 'pipe', 'ignore'],
        })
        let output = ''
        child.stdout.setEncoding('utf8').on('data', (chunk: string) => (output += chunk))
        const timer = setTimeout(() => child.kill('SIGKILL'), 4000)
        try {
          const exit = new Promise<number>((resolve, reject) => {
            child.once('error', reject)
            child.once('close', (code) => resolve(code ?? -1))
          })
          child.stdin.end(
            JSON.stringify({
              hook_event_name: 'SessionStart',
              session_id: '123e4567-e89b-42d3-a456-426614174000',
              cwd: root + '/folder\\nwith "quotes"',
            }),
          )
          expect(await exit).toBe(0)
          return output
        } finally {
          clearTimeout(timer)
          if (child.exitCode === null) child.kill('SIGKILL')
        }
      }
      expect(await invoke()).toBe('{"context":"line one\\nline two; \\\"quoted\\\""}')
      mode = 'denial'
      expect(await invoke()).toBe('')
      mode = 'partial'
      expect(await invoke()).toBe('')
      expect(received).toHaveLength(3)
      expect(JSON.parse(received[0]!).cwd).toBe(root + '/folder\\nwith "quotes"')
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(root, { recursive: true, force: true })
    }
  })

  it('refuses malformed config without overwriting it', async () => {
    const root = await vault()
    try {
      await mkdir(join(root, '.codex'), { recursive: true })
      const path = join(root, '.codex', 'hooks.json')
      await writeFile(path, '{broken')
      await expect(reconcileCodexSessionStart(root)).rejects.toThrow(/Malformed Codex hooks config/)
      expect(await readFile(path, 'utf8')).toBe('{broken')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('refuses a config path that escapes through a symlink', async () => {
    const root = await vault()
    const outside = await mkdtemp(join(tmpdir(), 'holi-codex-outside-'))
    try {
      await symlink(outside, join(root, '.codex'))
      await expect(reconcileCodexSessionStart(root)).rejects.toThrow(/not owned by vault/)
      expect(await readFile(join(outside, 'hooks.json'), 'utf8').catch(() => null)).toBeNull()
    } finally {
      await rm(root, { recursive: true, force: true })
      await rm(outside, { recursive: true, force: true })
    }
  })
})
