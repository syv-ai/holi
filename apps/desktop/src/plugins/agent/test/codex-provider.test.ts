import { execFileSync } from 'node:child_process'
import { describe, expect, it, vi } from 'vitest'
import {
  codexProvider,
  NOTIFY_JS,
  NOTIFY_SCRIPT,
  notifyOverride,
  NOTIFICATIONS_OVERRIDE,
  readTurn,
  registerCodexRoutes,
  SESSION_ENV,
  GENERATION_ENV,
  VAULT_ROOT_ENV,
  windowsNotifyOverride,
} from '../main/codex'
import type { BridgeRoute } from '../../../main/plugin-api'
import { delimiter, join } from 'node:path'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'

const TARGET = { root: '/Users/ada/Holi/syv/vault', configDir: '/home/.codex', binDir: '/holi/bin' }
const SIGNAL = new AbortController().signal

const POSIX_NOTIFY = `notify=["sh","-c","case \\"\${HOLI_AGENT_SESSION:-}\\" in p*) ;; *) exit 0 ;; esac; case \\"$HOLI_AGENT_SESSION\\" in *[!0-9a-fp]*) exit 0 ;; esac; holi_dir=\\"\${HOLI_AGENT_VAULT_ROOT:-}\\"; [ -n \\"$holi_dir\\" ] && [ -f \\"$holi_dir/.holi/vault\\" ] || exit 0; holi_env=\\"$holi_dir/.holi/state/bridge.local.env\\"; HOLI_BRIDGE_PORT=$(grep '^HOLI_BRIDGE_PORT=' \\"$holi_env\\" 2>/dev/null | head -n 1 | cut -d= -f2-); HOLI_BRIDGE_TOKEN=$(grep '^HOLI_BRIDGE_TOKEN=' \\"$holi_env\\" 2>/dev/null | head -n 1 | cut -d= -f2-); case \\"$HOLI_BRIDGE_PORT$HOLI_BRIDGE_TOKEN\\" in *[!0-9a-f]*) exit 0 ;; esac; if [ -n \\"$HOLI_BRIDGE_PORT\\" ] && [ -n \\"$HOLI_BRIDGE_TOKEN\\" ]; then printf '%s' \\"$1\\" | curl -s -m 2 -o /dev/null -H 'content-type: application/json' --data-binary @- \\"http://127.0.0.1:$HOLI_BRIDGE_PORT/codex/turn-end?t=$HOLI_BRIDGE_TOKEN&session=$HOLI_AGENT_SESSION&generation=$HOLI_AGENT_GENERATION\\" >/dev/null 2>&1; fi; true","holi-notify"]`

describe.each(['darwin', 'linux'] as const)('the Codex launch on %s', (platform) => {
  it('keeps the hook and its arguments as they have always been', () => {
    const cmd = codexProvider({ resolveBin: () => '/usr/local/bin/codex', platform }).terminal(
      TARGET,
    )
    expect(cmd?.args).toEqual([
      '-c',
      POSIX_NOTIFY,
      '-c',
      'tui.notifications=["approval-requested"]',
    ])
  })
})

describe('the Codex launch on win32', () => {
  const NODE = 'C:\\Program Files\\Holi\\resources\\node.exe'

  it('runs the hook on the bundled Node', () => {
    const cmd = codexProvider({
      resolveBin: () => 'codex',
      platform: 'win32',
      windowsNode: () => NODE,
    }).terminal(TARGET)
    expect(cmd?.args).toEqual(['-c', windowsNotifyOverride(NODE), '-c', NOTIFICATIONS_OVERRIDE])
    const override = JSON.parse(windowsNotifyOverride(NODE).slice('notify='.length))
    expect(override).toEqual([NODE, '-e', NOTIFY_JS])
  })

  it('starts Codex without the hook, and says so once, when there is no runtime', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const codex = codexProvider({
        resolveBin: () => 'codex',
        platform: 'win32',
        windowsNode: () => null,
      })
      expect(codex.terminal(TARGET)?.args).toEqual(['-c', NOTIFICATIONS_OVERRIDE])
      expect(codex.terminal(TARGET, { prompt: 'hi' })?.args).toEqual([
        '-c',
        NOTIFICATIONS_OVERRIDE,
        '--',
        'hi',
      ])
      expect(log).toHaveBeenCalledTimes(1)
      expect(String(log.mock.calls[0]?.[0])).toMatch(/^\[codex\] /)
    } finally {
      log.mockRestore()
    }
  })
})

describe('the Codex provider', () => {
  it('admits only history in the command-selected Codex home with the exact native id and cwd', async () => {
    const root = await mkdtemp(join(tmpdir(), 'holi-codex-history-'))
    try {
      const home = join(root, 'effective-home')
      const cwd = join(root, 'vault')
      const id = '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a51'
      const dir = join(home, 'archived_sessions', '2026')
      await mkdir(dir, { recursive: true })
      await writeFile(
        join(dir, 'saved.jsonl'),
        `${JSON.stringify({ type: 'session_meta', payload: { id, cwd } })}\n`,
      )
      const provider = codexProvider({ resolveBin: () => '/codex', platform: 'linux' })
      const command = provider.terminal(TARGET, { resume: id })!
      command.env.CODEX_HOME = home
      expect(await provider.canResume?.(command, cwd, id)).toBe(true)
      expect(await provider.canResume?.(command, cwd, `${id.slice(0, -1)}2`)).toBe(false)
      expect(await provider.canResume?.(command, `${cwd}-other`, id)).toBe(false)
      await writeFile(
        join(dir, 'saved.jsonl'),
        `${JSON.stringify({ type: 'session_meta', payload: { id, cwd } })}\n${JSON.stringify({ type: 'response_item', content: 'synthetic'.repeat(200000) })}\n`,
      )
      expect(await provider.canResume?.(command, cwd, id)).toBe(true)
      await writeFile(
        join(dir, 'duplicate.jsonl'),
        `${JSON.stringify({ type: 'session_meta', payload: { id, cwd } })}\n`,
      )
      expect(await provider.canResume?.(command, cwd, id)).toBe(false)
      await rm(join(dir, 'duplicate.jsonl'))
      await writeFile(
        join(dir, 'saved.jsonl'),
        `${JSON.stringify({ type: 'unrelated' })}\n${JSON.stringify({ type: 'session_meta', payload: { id, cwd } })}\n`,
      )
      expect(await provider.canResume?.(command, cwd, id)).toBe(false)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
  const codex = codexProvider({ resolveBin: () => '/usr/local/bin/codex', platform: 'linux' })

  it('runs Codex with its hook, notifications, and host-owned session identity', () => {
    const cmd = codex.terminal(TARGET, {
      session: 'p0123456789ab',
      generation: '0123456789abcdef0123456789abcdef',
    })
    expect(cmd?.bin).toBe('/usr/local/bin/codex')
    expect(cmd?.args).toEqual(['-c', notifyOverride(), '-c', NOTIFICATIONS_OVERRIDE])
    expect(NOTIFICATIONS_OVERRIDE).toBe('tui.notifications=["approval-requested"]')
    expect(cmd?.env[SESSION_ENV]).toBe('p0123456789ab')
    expect(cmd?.env[GENERATION_ENV]).toBe('0123456789abcdef0123456789abcdef')
    expect(cmd?.env[VAULT_ROOT_ENV]).toBe(TARGET.root)
    expect(cmd?.env.PATH?.startsWith(`/holi/bin${delimiter}`)).toBe(true)
  })

  it('puts a first ask after --, and picks up a conversation', () => {
    expect(codex.terminal(TARGET, { prompt: 'resume' })?.args.slice(4)).toEqual(['--', 'resume'])
    expect(codex.terminal(TARGET, { resume: 'pick' })?.args.slice(4)).toEqual(['resume'])
    expect(
      codex
        .terminal(TARGET, { resume: '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a51', prompt: 'go on' })
        ?.args.slice(4),
    ).toEqual(['resume', '--', '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a51', 'go on'])
    expect(() => codex.terminal(TARGET, { resume: '--yolo' })).toThrow()
  })

  it('has no terminal without the CLI', () => {
    const missing = codexProvider({ resolveBin: () => null, platform: 'linux' })
    expect(missing.terminal(TARGET)).toBeNull()
    expect(missing.installed()).toBe(false)
  })

  it('writes the hook as a TOML array of strings', () => {
    const value = notifyOverride().slice('notify='.length)
    expect(JSON.parse(value)).toEqual(['sh', '-c', NOTIFY_SCRIPT, 'holi-notify'])
  })

  it('has a hook that parses as shell and does nothing outside a session', () => {
    execFileSync('sh', ['-n', '-c', NOTIFY_SCRIPT])
    const env = { PATH: process.env.PATH ?? '' }
    expect(() =>
      execFileSync('sh', ['-c', NOTIFY_SCRIPT, 'holi-notify', '{}'], { env }),
    ).not.toThrow()
  })
})

describe('the Codex turn report', () => {
  it('consumes an attributed Codex notify fixture and ignores additive fields', () => {
    const notifyFixture = {
      type: 'agent-turn-complete',
      'thread-id': '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a51',
      'input-messages': ['Review the release', 'follow-up'],
      'last-assistant-message': 'Complete',
      future_codex_field: { ignored: true },
    }
    expect(readTurn(JSON.stringify(notifyFixture))).toEqual({
      name: 'Review the release',
      conversationId: '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a51',
    })
    expect(readTurn(JSON.stringify({ ...notifyFixture, 'thread-id': 'not-a-uuid' }))).toEqual({})
    expect(
      readTurn(JSON.stringify({ ...notifyFixture, 'input-messages': ['Changed ask'] })),
    ).toEqual({
      name: 'Changed ask',
      conversationId: '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a51',
    })
  })

  it('names the session by its first ask, and its thread', () => {
    expect(
      readTurn(
        JSON.stringify({
          type: 'agent-turn-complete',
          'thread-id': '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a51',
          'input-messages': ['Tidy the inbox', 'and more'],
          'last-assistant-message': 'Done.',
        }),
      ),
    ).toEqual({ name: 'Tidy the inbox', conversationId: '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a51' })
    expect(readTurn('not json')).toEqual({})
    expect(readTurn(JSON.stringify({ 'thread-id': 'bad id with spaces' }))).toEqual({})
    expect(readTurn(JSON.stringify({ 'thread-id': '--yolo' }))).toEqual({})
  })

  it('routes only generation-bound session starts and completed turns', async () => {
    const routes = new Map<string, BridgeRoute>()
    const starts: unknown[] = []
    const completed: unknown[] = []
    const dispose = registerCodexRoutes(
      { route: (path, route) => (routes.set(path, route), () => routes.delete(path)) },
      {
        onTurn: () => {
          throw new Error('Codex completion must use native ownership admission')
        },
        onSessionStart: (...args) => void starts.push(args),
        onTurnComplete: (...args) => void completed.push(args),
      },
    )
    const generation = '0123456789abcdef0123456789abcdef'
    const id = 'p0123456789ab'
    const conversationId = '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a51'
    await routes.get('/codex/session-start')!.handle(
      'syv/vault',
      new URLSearchParams({ session: id, generation }),
      JSON.stringify({
        hook_event_name: 'SessionStart',
        session_id: conversationId,
        source: 'resume',
      }),
      SIGNAL,
    )
    await routes.get('/codex/session-start')!.handle(
      'syv/vault',
      new URLSearchParams({ session: id }),
      JSON.stringify({
        hook_event_name: 'SessionStart',
        session_id: conversationId,
        source: 'resume',
      }),
      SIGNAL,
    )
    await routes.get('/codex/turn-end')!.handle(
      'syv/vault',
      new URLSearchParams({ session: id, generation }),
      JSON.stringify({
        type: 'agent-turn-complete',
        'thread-id': conversationId,
        'input-messages': ['Plan'],
      }),
      SIGNAL,
    )
    expect(starts).toEqual([['syv/vault', id, generation, conversationId]])
    expect(completed).toEqual([['syv/vault', id, generation, { conversationId, name: 'Plan' }]])
    dispose()
    expect(routes.size).toBe(0)
  })
})
