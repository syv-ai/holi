import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readClaudeJobEvent } from '../main/claude/jobs'
import { claudeProvider } from '../main/claude'
import { readJobEvent } from '../main/codex'
import { createJobs } from '../main/host/jobs'
import { createWindowsJobs } from '../main/host/windows-jobs'
import type { JobsProvider } from '../main/provider'
import { trackedJobProcesses } from './fixtures/tracked-job-processes'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const answer = '{"labels":["reply-needed"]}'
const codex = [
  { type: 'turn.started' },
  { type: 'item.completed', item: { type: 'reasoning', text: 'private reasoning' } },
  { type: 'item.completed', item: { type: 'command_execution', aggregated_output: 'tool output' } },
  { type: 'item.completed', item: { type: 'agent_message', text: answer } },
  { type: 'turn.completed' },
]
const claude = [
  { type: 'assistant', message: { content: [{ type: 'text', text: 'partial' }] } },
  { type: 'result', subtype: 'success', is_error: false, result: answer },
]

describe.each([
  ['POSIX host', createJobs],
  ['Windows host', createWindowsJobs],
] as const)('%s final replies', (_, factory) => {
  it.each([
    ['codex', codex, readJobEvent],
    ['claude', claude, readClaudeJobEvent],
  ] as const)(
    'publishes only the successful final %s answer after the owned run settles',
    async (id, events, parse) => {
      const root = await mkdtemp(join(tmpdir(), 'holi-job-reply-'))
      cleanups.push(() => rm(root, { recursive: true, force: true }))
      const script = join(root, 'producer.cjs')
      await writeFile(
        script,
        events.map((event) => `console.log(${JSON.stringify(JSON.stringify(event))})`).join('\n'),
      )
      const tracked = trackedJobProcesses(root)
      const jobs = factory({
        vault: { root, remote: 'test/reply' },
        scratchRoot: join(root, 'scratch'),
        onChange: () => {},
        spawn: tracked.spawn,
        log: () => {},
      })
      cleanups.push(async () => {
        await tracked.drain()
        await jobs.leave()
      })
      const provider: JobsProvider = {
        id,
        label: id,
        installed: () => true,
        notInstalled: 'missing',
        configure: async () => null,
        terminal: () => null,
        capabilities: {
          jobs: {
            command: () => ({ bin: process.execPath, args: [script], env: {} }),
            event: parse,
          },
        },
      }
      const started = await jobs.start({
        provider,
        name: 'labels',
        prompt: 'classify',
        scope: { read: [], write: [] },
      })
      expect(started.ok).toBe(true)
      if (!started.ok) throw new Error(started.message)
      await vi.waitFor(() => expect(jobs.reply(started.sessionId)).toBe(answer))
      expect(jobs.sessions().find((row) => row.id === started.sessionId)?.outcome).toBe('completed')
      await jobs.stop(started.sessionId)
      expect(jobs.reply(started.sessionId)).toBeNull()
    },
  )

  it.each(['failed', 'partial', 'oversized', 'error-after-completion'] as const)(
    'does not publish a %s Codex answer',
    async (kind) => {
      const root = await mkdtemp(join(tmpdir(), 'holi-job-reply-'))
      cleanups.push(() => rm(root, { recursive: true, force: true }))
      const script = join(root, 'producer.cjs')
      const events = [
        { type: 'turn.started' },
        {
          type: 'item.completed',
          item: { type: 'agent_message', text: kind === 'oversized' ? 'é'.repeat(40_000) : answer },
        },
        ...(kind === 'partial' ? [] : [{ type: 'turn.completed' }]),
        ...(kind === 'failed' ? [{ type: 'turn.failed', error: { message: 'failed' } }] : []),
        ...(kind === 'error-after-completion' ? [{ type: 'error', message: 'failed' }] : []),
      ]
      await writeFile(
        script,
        events.map((event) => `console.log(${JSON.stringify(JSON.stringify(event))})`).join('\n'),
      )
      const tracked = trackedJobProcesses(root)
      const jobs = factory({
        vault: { root, remote: 'test/reply' },
        scratchRoot: join(root, 'scratch'),
        onChange: () => {},
        spawn: tracked.spawn,
        log: () => {},
      })
      cleanups.push(async () => {
        await tracked.drain()
        await jobs.leave()
      })
      const provider: JobsProvider = {
        id: 'codex',
        label: 'Codex',
        installed: () => true,
        notInstalled: 'missing',
        configure: async () => null,
        terminal: () => null,
        capabilities: {
          jobs: {
            command: () => ({ bin: process.execPath, args: [script], env: {} }),
            event: readJobEvent,
          },
        },
      }
      const started = await jobs.start({
        provider,
        name: 'labels',
        prompt: 'classify',
        scope: { read: [], write: [] },
      })
      if (!started.ok) throw new Error(started.message)
      await vi.waitFor(() =>
        expect(jobs.sessions().find((row) => row.id === started.sessionId)?.outcome).toBeDefined(),
      )
      expect(jobs.reply(started.sessionId)).toBeNull()
    },
  )
})

it('uses the requested vault sign-in for isolated Claude jobs even after configuring another vault', async () => {
  const root = await mkdtemp(join(tmpdir(), 'holi-claude-job-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const first = { root: join(root, 'first'), remote: 'test/first' }
  const second = { root: join(root, 'second'), remote: 'test/second' }
  await Promise.all([mkdir(first.root), mkdir(second.root)])
  const provider = claudeProvider({
    userData: join(root, 'data'),
    holiBin: () => join(root, 'bin', 'holi'),
    systemPrefersDark: () => false,
    resolveBin: () => process.execPath,
  })
  const config = await provider.configure(first)
  await provider.configure(second)
  const command = provider.capabilities.jobs!.command({
    cwd: join(root, 'scratch'),
    root: first.root,
    state: join(root, 'state'),
    prompt: 'Classify mail.',
    noTools: true,
  })
  expect(command?.env.CLAUDE_CONFIG_DIR).toBe(config?.dir)
  expect(command?.args).toEqual(
    expect.arrayContaining(['--tools', '', '--strict-mcp-config', '--no-session-persistence']),
  )
  expect(command?.args.some((arg) => arg.includes('skip-permissions'))).toBe(false)
})
