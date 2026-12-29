import { expect, it, vi } from 'vitest'
import type { PluginCtx } from '../../../main/plugin-api'
import { dreamAgent, type DreamRequest } from '../main/dream-agent'

function context(provider: string) {
  const calls: [string, unknown][] = []
  const ctx = {
    call: vi.fn(async (name: string, params: unknown): Promise<unknown> => {
      calls.push([name, params])
      if (name === 'agent.job' || name === 'agent.launch')
        return { ok: true, sessionId: 'dream-run' }
      if (name === 'agent.runStatus')
        return {
          kind: 'live',
          session: { id: 'dream-run', provider, state: 'idle', outcome: 'completed' },
        }
      if (name === 'agent.reply') return { output: '{"archive":[0],"add":[]}' }
      if (name === 'agent.stop') return { ok: true }
      throw new Error('Unexpected capability')
    }),
  } as unknown as PluginCtx
  return { ctx, calls }
}

const request = (provider: string): DreamRequest => ({
  name: 'Memory review',
  provider,
  memory: '- 2026-01-02 · Uses concise notes',
  archive: '',
  reports: ['Recent report'],
  signal: new AbortController().signal,
})

it('returns a completed memory review and stops only its run without tools', async () => {
  const { ctx, calls } = context('claude')
  await expect(dreamAgent(ctx, request('claude'))).resolves.toBe('{"archive":[0],"add":[]}')
  expect(calls).toContainEqual([
    'agent.job',
    expect.objectContaining({
      provider: 'claude',
      scope: { read: [], write: [] },
      tools: 'none',
      prompt: expect.stringMatching(/zero-based indices of original .*memory lines/),
    }),
  ])
  expect(calls).toContainEqual(['agent.stop', { id: 'dream-run' }])
})

it('refuses providers without launching an agent', async () => {
  const { ctx, calls } = context('codex')
  await expect(dreamAgent(ctx, request('codex'))).rejects.toThrow(/cannot review/)
  expect(calls).toHaveLength(0)
})
