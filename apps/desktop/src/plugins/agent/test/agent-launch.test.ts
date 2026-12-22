import { describe, expect, it, vi } from 'vitest'
import { agentCapabilities } from '../main/host/capabilities'
import {
  createCapabilityRegistry,
  type CapabilityContext,
} from '../../../main/capabilities/registry'

function rig() {
  const launch = vi.fn(async () => ({ ok: true as const, sessionId: 'abcd1234' }))
  const registry = createCapabilityRegistry()
  registry.register(
    ['agent'],
    agentCapabilities({
      presentationLease: () => () => true,
      sessions: { launch } as never,
      own: {} as never,
      jobs: {} as never,
      fenced: {} as never,
      providers: () => [],
      terminals: {} as never,
      liveRemote: () => 'syv/vault',
      commitNow: async () => null,
      defaultProvider: async () => 'claude' as const,
    }),
  )
  const ctx = { remote: 'syv/vault', root: '/tmp/vault', bundle: null } as CapabilityContext
  return {
    launch,
    run: (door: 'ui' | 'cli', params: unknown) => registry.run('agent.launch', door, ctx, params),
  }
}

describe('agent.launch', () => {
  it('passes an MCP config through to the session', async () => {
    const { launch, run } = rig()
    await run('ui', {
      name: 'Meeting',
      prompt: 'go',
      unattended: true,
      mcpConfig: '/Users/me/mcp.json',
    })
    expect(launch).toHaveBeenCalledWith({
      name: 'Meeting',
      prompt: 'go',
      unattended: true,
      mcpConfig: '/Users/me/mcp.json',
    })
  })

  it('refuses an MCP config that is not an absolute path to a .json file', async () => {
    const { launch, run } = rig()
    await expect(
      run('ui', { name: 'M', prompt: 'go', unattended: false, mcpConfig: 'mcp.json' }),
    ).rejects.toThrow(/absolute/)
    await expect(
      run('ui', { name: 'M', prompt: 'go', unattended: false, mcpConfig: '/etc/passwd' }),
    ).rejects.toThrow(/\.json/)
    expect(launch).not.toHaveBeenCalled()
  })

  it('passes allow and deny rules through to the session', async () => {
    const { launch, run } = rig()
    await run('ui', {
      name: 'Meeting',
      prompt: 'go',
      unattended: false,
      allow: ['Bash(holi meeting:*)'],
      deny: ['Read', 'WebFetch'],
    })
    expect(launch).toHaveBeenCalledWith({
      name: 'Meeting',
      prompt: 'go',
      unattended: false,
      allow: ['Bash(holi meeting:*)'],
      deny: ['Read', 'WebFetch'],
    })
  })

  it('refuses deny rules that are not a list of text', async () => {
    const { launch, run } = rig()
    await expect(
      run('ui', { name: 'M', prompt: 'go', unattended: false, deny: 'Read' }),
    ).rejects.toThrow(/deny/)
    await expect(
      run('ui', { name: 'M', prompt: 'go', unattended: false, deny: [1] }),
    ).rejects.toThrow(/deny/)
    expect(launch).not.toHaveBeenCalled()
  })

  it('starts nothing for a caller that does not say whether anyone is watching', async () => {
    const { launch, run } = rig()
    await expect(run('ui', { name: 'M', prompt: 'go' })).rejects.toThrow()
    await expect(run('ui', { name: 'M', prompt: 'go', unattended: 'no' })).rejects.toThrow()
    expect(launch).not.toHaveBeenCalled()
  })

  it('stays the UI door alone', async () => {
    const { run } = rig()
    await expect(run('cli', { name: 'M', prompt: 'go', unattended: false })).rejects.toThrow(
      /no such method/,
    )
  })
})
