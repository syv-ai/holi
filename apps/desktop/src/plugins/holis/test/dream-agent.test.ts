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

it('keeps bounded memory and report input when the archive is large', async () => {
  const { ctx, calls } = context('claude')
  const archive = `${'- 2026-01-02 · archived detail\n'.repeat(20_000)}- 2026-01-03 · token ghp_123456789012345678901234567890123456\n- 2026-01-03 · newest archive fact`

  await dreamAgent(ctx, {
    ...request('claude'),
    memory: '- 2026-01-03 · current fact',
    archive,
    reports: ['Recent report with useful context'],
  })

  const launch = calls.find(([name]) => name === 'agent.job')
  const prompt = (launch?.[1] as { prompt: string }).prompt
  expect(prompt).toContain('- 2026-01-03 · current fact')
  expect(prompt).toContain('Recent report with useful context')
  expect(prompt).toContain('- 2026-01-03 · newest archive fact')
  expect(prompt).not.toContain('ghp_123456789012345678901234567890123456')
})

it('refuses providers without launching an agent', async () => {
  const { ctx, calls } = context('codex')
  await expect(dreamAgent(ctx, request('codex'))).rejects.toThrow(/cannot review/)
  expect(calls).toHaveLength(0)
})
