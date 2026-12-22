import { describe, expect, it, vi } from 'vitest'
import { formatMergeConflict, readMergeConflicts, VAULT_SETTING_DEFAULTS } from '@holi/shared'
import { resolveMergeConflicts } from '../main/merge-conflicts'
import { readVaultSettings, type PluginCtx } from '../../../main/plugin-api'
import { runMergeAgent } from '../main/merge-agent'

vi.mock('../../../main/plugin-api', () => ({
  readVaultSettings: vi.fn(async () => ({ agentProvider: 'pi' })),
}))

const context = { root: '/vault', activationSignal: new AbortController().signal } as PluginCtx

describe('resolveMergeConflicts', () => {
  it('uses the configured provider and preserves text outside resolved ranges', async () => {
    const source = `before\n${formatMergeConflict('local', 'incoming')}\nafter`
    let selected = ''
    const id = readMergeConflicts(source)[0]!.id
    const result = await resolveMergeConflicts(context, source, async (provider) => {
      selected = provider
      return JSON.stringify({ resolutions: [{ id, text: 'resolved' }] })
    })
    expect(selected).toBe('pi')
    expect(result.text).toBe('before\nresolved\nafter')
  })

  it('leaves Codex conflicts untouched without launching an agent', async () => {
    vi.mocked(readVaultSettings).mockResolvedValueOnce({
      ...VAULT_SETTING_DEFAULTS,
      warnings: [],
      agentProvider: 'codex',
    })
    const run = vi.fn()
    await expect(
      resolveMergeConflicts(context, formatMergeConflict('local', 'incoming'), run),
    ).rejects.toThrow('cannot resolve')
    expect(run).not.toHaveBeenCalled()
    const call = vi.fn()
    await expect(
      runMergeAgent({
        ctx: { ...context, call },
        provider: 'codex',
        prompt: 'Resolve a conflict',
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow('cannot run')
    expect(call).not.toHaveBeenCalled()
  })

  it.each(['claude', 'pi'] as const)('runs %s with tools disabled', async (provider) => {
    const call = vi.fn(async (name: string) => {
      if (name === 'agent.job' || name === 'agent.launch')
        return { ok: true, sessionId: 'merge-session' }
      if (name === 'agent.sessions')
        return [{ id: 'merge-session', provider, state: 'idle', outcome: 'completed' }]
      if (name === 'agent.reply') return { output: 'resolved' }
      if (name === 'agent.stop') return { ok: true }
      throw new Error('Unsupported agent operation')
    })
    await expect(
      runMergeAgent({
        ctx: { ...context, call },
        provider,
        prompt: 'Resolve a conflict',
        signal: new AbortController().signal,
      }),
    ).resolves.toBe('resolved')
    expect(call).toHaveBeenCalledWith(
      provider === 'pi' ? 'agent.launch' : 'agent.job',
      expect.objectContaining({ provider, tools: 'none', unattended: true }),
    )
  })

  it('rejects invalid JSON and fenced payloads with invalid resolution data', async () => {
    const source = formatMergeConflict('local', 'incoming')
    await expect(
      resolveMergeConflicts(context, source, async () => '```json\n{}\n```'),
    ).rejects.toThrow()
    await expect(resolveMergeConflicts(context, source, async () => '{not json')).rejects.toThrow()
  })
})
