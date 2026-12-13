import { ChildProcess } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readClaudeJobEvent } from '../main/claude/jobs'
import { claudeProvider } from '../main/claude'
import { readJobEvent } from '../main/codex'
import { createJobs } from '../main/host/jobs'
import { createWindowsJobs } from '../main/host/windows-jobs'
import type { JobsProvider } from '../main/provider'
import { ownedProcessDrain } from '../../../main/plugin-api'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const answer = '{"labels":["reply-needed"]}'
const codex = [
  { type: 'turn.started' },
  { type: 'item.completed', item: { type: 'reasoning', text: 'private reasoning' } },
  { type: 'item.completed', item: { type: 'agent_message', text: 'partial' } },
  { type: 'item.completed', item: { type: 'command_execution', aggregated_output: 'tool output' } },
  { type: 'item.completed', item: { type: 'agent_message', text: answer } },
  { type: 'turn.completed' },
]
const claude = [
  { type: 'assistant', message: { content: [{ type: 'text', text: 'partial' }] } },
  { type: 'result', subtype: 'success', is_error: false, result: answer },
]

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => (resolve = done))
  return { promise, resolve }
}

async function replyRun(
  factory: typeof createJobs,
  parse: JobsProvider['capabilities']['jobs']['event'],
) {
  const root = await mkdtemp(join(tmpdir(), 'holi-job-reply-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const ownership = deferred<void>()
  const releasing = deferred<void>()
  const released = deferred<void>()
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const child = Object.assign(new ChildProcess(), {
    stdout,
    stderr,
    ownedCompletion: ownership.promise.then(() => 'empty' as const),
    [ownedProcessDrain]: { drain: () => ownership.promise },
  })
  const published: Array<string | null> = []
  const jobs = factory({
    platform: 'darwin',
    vault: { root, remote: 'test/reply' },
    scratchRoot: join(root, 'scratch'),
    onChange: (rows) => {
      for (const row of rows) {
        if (row.outcome === 'completed') published.push(jobs.reply(row.id))
      }
    },
    spawn: () => child,
    log: () => {},
  })
  async function output(events: readonly unknown[] = [], code = 0) {
    if (child.exitCode !== null) return
    const closed = Promise.all(
      [stdout, stderr].map(
        (stream) => new Promise<void>((resolve) => stream.once('close', resolve)),
      ),
    )
    stdout.end(events.map((event) => JSON.stringify(event) + '\n').join(''))
    stderr.end()
    Object.assign(child, { exitCode: code })
    child.emit('exit', code, null)
    await closed
    child.emit('close', code, null)
  }
  cleanups.push(async () => {
    ownership.resolve()
    released.resolve()
    await output()
    await jobs.leave()
  })
  const provider: JobsProvider = {
    id: 'fixture',
    label: 'Fixture',
    installed: () => true,
    notInstalled: 'missing',
    configure: async () => null,
    terminal: () => null,
    release: async () => {
      releasing.resolve()
      await released.promise
    },
    capabilities: {
      jobs: {
        command: () => ({ bin: 'fixture', args: [], env: {} }),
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
  if (!started.ok) throw new Error(started.message)
  const id = started.sessionId
  child.emit('spawn')
  return {
    jobs,
    id,
    published,
    row: () => jobs.sessions().find((row) => row.id === id),
    output,
    async finalize() {
      ownership.resolve()
      await releasing.promise
    },
    release: () => released.resolve(),
  }
}

describe.each([
  ['POSIX host', createJobs],
  ['Windows host', createWindowsJobs],
] as const)('%s final replies', (_, factory) => {
  it.each([
    ['codex', codex, readJobEvent],
    ['claude', claude, readClaudeJobEvent],
  ] as const)(
    'publishes only the successful final %s answer after the owned run settles',
    async (_id, events, parse) => {
      const run = await replyRun(factory, parse)
      await run.output(events)
      expect(run.jobs.reply(run.id)).toBeNull()
      expect(run.row()).toMatchObject({ state: 'working' })
      expect(run.row()?.outcome).toBeUndefined()
      await run.finalize()
      expect(run.jobs.reply(run.id)).toBeNull()
      expect(run.row()?.outcome).toBeUndefined()
      run.release()
      await vi.waitFor(() => expect(run.jobs.reply(run.id)).toBe(answer))
      expect(run.row()).toMatchObject({ state: 'idle', outcome: 'completed' })
      expect(run.published.length).toBeGreaterThan(0)
      expect(run.published.every((output) => output === answer)).toBe(true)
      await run.jobs.stop(run.id)
      expect(run.jobs.reply(run.id)).toBeNull()
    },
  )

  it.each([
    'failed',
    'partial',
    'oversized',
    'error-after-completion',
    'process-failed',
    'tool-only',
  ] as const)('does not publish a %s Codex answer', async (kind) => {
    const run = await replyRun(factory, readJobEvent)
    const events = [
      { type: 'turn.started' },
      {
        type: 'item.completed',
        item:
          kind === 'tool-only'
            ? { type: 'command_execution', aggregated_output: answer }
            : { type: 'agent_message', text: kind === 'oversized' ? 'é'.repeat(40_000) : answer },
      },
      ...(kind === 'partial' ? [] : [{ type: 'turn.completed' }]),
      ...(kind === 'failed' ? [{ type: 'turn.failed', error: { message: 'failed' } }] : []),
      ...(kind === 'error-after-completion' ? [{ type: 'error', message: 'failed' }] : []),
    ]
    await run.output(events, kind === 'process-failed' ? 1 : 0)
    await run.finalize()
    run.release()
    await vi.waitFor(() => expect(run.row()?.outcome).toBeDefined())
    expect(run.row()?.outcome).toBe(
      kind === 'oversized' || kind === 'tool-only' ? 'completed' : 'failed',
    )
    expect(run.jobs.reply(run.id)).toBeNull()
  })

  it.each(['failed', 'partial', 'empty'] as const)(
    'does not publish a %s Claude answer',
    async (kind) => {
      const run = await replyRun(factory, readClaudeJobEvent)
      await run.output([
        ...claude.slice(0, 1),
        ...(kind === 'partial'
          ? []
          : [
              {
                type: 'result',
                subtype: kind === 'failed' ? 'error_during_execution' : 'success',
                is_error: kind === 'failed',
                result: kind === 'empty' ? '' : answer,
              },
            ]),
      ])
      await run.finalize()
      run.release()
      await vi.waitFor(() => expect(run.row()?.outcome).toBeDefined())
      expect(run.jobs.reply(run.id)).toBeNull()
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
