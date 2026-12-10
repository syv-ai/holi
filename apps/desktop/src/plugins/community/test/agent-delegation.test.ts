import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createCommunityAgentDelegation } from '../main/agent-delegation'
import type { PrivateRouteHandler } from '../../../main/plugin-api'

const directories: string[] = []
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  )
})

describe('community agent delegation', () => {
  it('creates a grant, exposes its route, and revokes persisted access', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'community-agent-'))
    directories.push(userData)
    let handler: PrivateRouteHandler | undefined
    let disposed = false
    const delegation = createCommunityAgentDelegation({
      userData,
      root: '/vault',
      remote: 'owner/repo',
      snapshot: async () => ({ source: {}, manifest: {}, pin: {}, allow: [] }),
      provider: async () => 'claude',
      launch: async () => ({ ok: true, sessionId: 'session' }),
      stop: async () => ({ ok: true }),
      privateRoute: (_path, route) => {
        handler = route
        return {
          url: 'http://local',
          token: 'token',
          dispose: () => {
            disposed = true
          },
        }
      },
    })
    const pending = await delegation.approval('plugin')
    const grant = await delegation.grant('plugin', pending.token)
    expect(grant.approved).toBe(true)
    const environment = await delegation.environment('plugin')
    expect(environment.env.HOLI_AGENT_URL).toBe('http://local')
    const response = await handler?.('{"method":"list"}', new AbortController().signal)
    expect(response).toMatchObject({ status: 200 })
    await delegation.revoke('plugin')
    expect(disposed).toBe(true)
    expect((await delegation.approval('plugin')).approved).toBe(false)
    await delegation.close()
  })
})
