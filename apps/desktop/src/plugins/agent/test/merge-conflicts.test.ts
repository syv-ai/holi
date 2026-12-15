import { describe, expect, it, vi } from 'vitest'
import { formatMergeConflict, readMergeConflicts } from '@holi/shared'
import { resolveMergeConflicts } from '../main/merge-conflicts'
import type { PluginCtx } from '../../../main/plugin-api'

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

  it('rejects invalid JSON and fenced payloads with invalid resolution data', async () => {
    const source = formatMergeConflict('local', 'incoming')
    await expect(
      resolveMergeConflicts(context, source, async () => '```json\n{}\n```'),
    ).rejects.toThrow()
    await expect(resolveMergeConflicts(context, source, async () => '{not json')).rejects.toThrow()
  })
})
