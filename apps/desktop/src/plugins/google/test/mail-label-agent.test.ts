import { afterEach, expect, it, vi } from 'vitest'
import type { PluginCtx } from '../../../main/plugin-api'
import { MailLabelAgentCleanupError, runMailLabelAgent } from '../main/mail-label-agent'

afterEach(() => vi.useRealTimers())

function agent(
  provider: string,
  options: { outcome?: string; output?: string; stop?: boolean; unknownFirst?: boolean } = {},
) {
  let started = false
  let stopped = false
  let statusCalls = 0
  const call = vi.fn(async (name: string, params: unknown): Promise<unknown> => {
    if (name === 'agent.launch' || name === 'agent.job') {
      if (started) throw new Error('Already started')
      started = true
      return { ok: true, sessionId: 'owned' }
    }
    if (name === 'agent.stop') {
      expect(params).toEqual({ id: 'owned' })
      stopped = true
      return { ok: options.stop !== false }
    }
    if (!started || stopped) throw new Error('Run not live')
    if (name === 'agent.runStatus') {
      statusCalls++
      if (options.unknownFirst && statusCalls === 1) return { kind: 'unknown' }
      return {
        kind: 'live',
        session: {
          id: 'owned',
          name: 'Mail labels',
          provider,
          state: 'idle',
          outcome: options.outcome ?? 'completed',
        },
      }
    }
    if (name === 'agent.reply') return { output: options.output ?? '{"labels":["reply-needed"]}' }
    throw new Error(`Unknown capability: ${name}`)
  })
  return { ctx: { call } as unknown as PluginCtx, call }
}

it.each(['claude', 'pi', 'codex'])(
  'returns a completed %s response and stops only its own run',
  async (provider) => {
    const { ctx, call } = agent(provider)
    const output = await runMailLabelAgent({
      ctx,
      provider,
      prompt: 'private mail',
      signal: new AbortController().signal,
    })
    expect(JSON.parse(output)).toEqual({ labels: ['reply-needed'] })
    expect(call).toHaveBeenCalledWith(
      provider === 'pi' ? 'agent.launch' : 'agent.job',
      expect.objectContaining({
        provider,
        ...(provider === 'pi' ? { tools: 'none' } : { scope: { read: [], write: [] } }),
        ...(provider === 'claude' ? { tools: 'none' } : {}),
      }),
    )
    expect(call).toHaveBeenCalledWith('agent.stop', { id: 'owned' })
  },
)

it('waits through an unknown status before reading the completed run', async () => {
  const { ctx, call } = agent('claude', { unknownFirst: true })
  await expect(
    runMailLabelAgent({
      ctx,
      provider: 'claude',
      prompt: 'mail',
      signal: new AbortController().signal,
    }),
  ).resolves.toContain('reply-needed')
  expect(call.mock.calls.filter(([name]) => name === 'agent.runStatus')).toHaveLength(2)
})

it('never reads failed output and still stops its run', async () => {
  const { ctx, call } = agent('pi', { outcome: 'failed' })
  await expect(
    runMailLabelAgent({
      ctx,
      provider: 'pi',
      prompt: 'mail',
      signal: new AbortController().signal,
    }),
  ).rejects.toThrow()
  expect(call).not.toHaveBeenCalledWith('agent.reply', expect.anything())
  expect(call).toHaveBeenCalledWith('agent.stop', { id: 'owned' })
})

it('rejects an oversized final answer rather than returning truncated JSON', async () => {
  const { ctx } = agent('pi', { output: 'é'.repeat(40_000) })
  await expect(
    runMailLabelAgent({
      ctx,
      provider: 'pi',
      prompt: 'mail',
      signal: new AbortController().signal,
    }),
  ).rejects.toThrow(/too large/)
})

it('prevents replacement runs when cleanup cannot be confirmed', async () => {
  const { ctx, call } = agent('claude', { stop: false })
  const args = { ctx, provider: 'claude', prompt: 'mail', signal: new AbortController().signal }
  await expect(runMailLabelAgent(args)).rejects.toBeInstanceOf(MailLabelAgentCleanupError)
  await expect(runMailLabelAgent(args)).rejects.toBeInstanceOf(MailLabelAgentCleanupError)
  expect(call.mock.calls.filter(([name]) => name === 'agent.job')).toHaveLength(1)
})

it('cancels a waiting run within the two-minute lifecycle and confirms cleanup', async () => {
  vi.useFakeTimers()
  const { ctx, call } = agent('codex', { outcome: 'working' })
  const pending = runMailLabelAgent({
    ctx,
    provider: 'codex',
    prompt: 'mail',
    signal: new AbortController().signal,
  })
  const rejected = expect(pending).rejects.toThrow()
  await vi.advanceTimersByTimeAsync(120_000)
  await rejected
  expect(call).toHaveBeenCalledWith('agent.stop', { id: 'owned' })
})

it('stops a late launch after cancellation without admitting a replacement', async () => {
  const controller = new AbortController()
  let resolve!: (value: unknown) => void
  const launch = new Promise((done) => {
    resolve = done
  })
  const call = vi.fn(async (name: string): Promise<unknown> =>
    name === 'agent.launch' ? launch : { ok: true },
  )
  const ctx = { call } as unknown as PluginCtx
  const args = { ctx, provider: 'pi', prompt: 'mail', signal: controller.signal }
  const pending = runMailLabelAgent(args)
  controller.abort()
  await expect(pending).rejects.toBeInstanceOf(MailLabelAgentCleanupError)
  resolve({ ok: true, sessionId: 'late' })
  await vi.waitFor(() => expect(call).toHaveBeenCalledWith('agent.stop', { id: 'late' }))
  await expect(
    runMailLabelAgent({ ...args, signal: new AbortController().signal }),
  ).rejects.toBeInstanceOf(MailLabelAgentCleanupError)
})
