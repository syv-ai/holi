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
      startedFor: { read: async () => null, write: async () => {} },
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
  it('passes a validated per-run report token and refuses malformed tokens', async () => {
    const { launch, run } = rig()
    const reportToken = 'a'.repeat(64)
    await run('ui', { name: 'Meeting', prompt: 'go', reportToken })
    expect(launch).toHaveBeenCalledWith({ name: 'Meeting', prompt: 'go', reportToken })
    await expect(
      run('ui', { name: 'Meeting', prompt: 'go', reportToken: 'A'.repeat(64) }),
    ).rejects.toThrow(/reportToken/)
    expect(launch).toHaveBeenCalledTimes(1)
  })

  it('passes an MCP config through to the session', async () => {
    const { launch, run } = rig()
    await run('ui', { name: 'Meeting', prompt: 'go', mcpConfig: '/Users/me/mcp.json' })
    expect(launch).toHaveBeenCalledWith({
      name: 'Meeting',
      prompt: 'go',
      mcpConfig: '/Users/me/mcp.json',
    })
  })

  it('refuses an MCP config that is not an absolute path to a .json file', async () => {
    const { launch, run } = rig()
    await expect(run('ui', { name: 'M', prompt: 'go', mcpConfig: 'mcp.json' })).rejects.toThrow(
      /absolute/,
    )
    await expect(run('ui', { name: 'M', prompt: 'go', mcpConfig: '/etc/passwd' })).rejects.toThrow(
      /\.json/,
    )
    expect(launch).not.toHaveBeenCalled()
  })

  it('passes allow and deny rules through to the session', async () => {
    const { launch, run } = rig()
    await run('ui', {
      name: 'Meeting',
      prompt: 'go',
      allow: ['Bash(holi meeting:*)'],
      deny: ['Read', 'WebFetch'],
    })
    expect(launch).toHaveBeenCalledWith({
      name: 'Meeting',
      prompt: 'go',
      allow: ['Bash(holi meeting:*)'],
      deny: ['Read', 'WebFetch'],
    })
  })

  it('refuses deny rules that are not a list of text', async () => {
    const { launch, run } = rig()
    await expect(run('ui', { name: 'M', prompt: 'go', deny: 'Read' })).rejects.toThrow(/deny/)
    await expect(run('ui', { name: 'M', prompt: 'go', deny: [1] })).rejects.toThrow(/deny/)
    expect(launch).not.toHaveBeenCalled()
  })

  it('passes on what a caller says the run asks about, and refuses a word it does not know', async () => {
    const { launch, run } = rig()
    await run('ui', { name: 'M', prompt: 'go', permissions: 'guarded' })
    expect(launch).toHaveBeenCalledWith({ name: 'M', prompt: 'go', permissions: 'guarded' })
    launch.mockClear()
    await expect(run('ui', { name: 'M', prompt: 'go', permissions: 'none' })).rejects.toMatchObject(
      { code: 'BAD_REQUEST' },
    )
    expect(launch).not.toHaveBeenCalled()
  })

  it('stays the UI door alone', async () => {
    const { run } = rig()
    await expect(run('cli', { name: 'M', prompt: 'go' })).rejects.toThrow(/no such method/)
  })
})
