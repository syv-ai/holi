import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'
import { communityOwner } from '../main/owner'
import { communityMain } from '../main/index'
import type { PluginCtx } from '../../../main/plugin-api'
import { createFrameOrigins } from '../../../main/frame-origins'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('community installation owner', () => {
  test('shares installation and consent stores and serializes machine mutations', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'holi-community-owner-'))
    roots.push(userData)
    const first = communityOwner({ userData })
    const second = communityOwner({ userData })
    expect(first).toBe(second)

    const entered: string[] = []
    let release!: () => void
    const blocked = new Promise<void>((resolve) => (release = resolve))
    const a = first.mutate(async () => {
      entered.push('a-start')
      await blocked
      entered.push('a-end')
    })
    const b = second.mutate(async () => {
      entered.push('b')
    })
    await Promise.resolve()
    expect(entered).toEqual(['a-start'])
    release()
    await Promise.all([a, b])
    expect(entered).toEqual(['a-start', 'a-end', 'b'])
  })

  test('forwards server events only to its captured vault and stops its own servers', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'holi-community-owner-'))
    roots.push(userData)
    const owner = communityOwner({ userData })
    const eventsA: unknown[] = []
    const eventsB: unknown[] = []
    const a = owner.attach('/vault/a', 'a', {
      emit: (_remote, _name, payload) => eventsA.push(payload),
      frameOrigin: () => () => {},
    })
    const b = owner.attach('/vault/b', 'b', {
      emit: (_remote, _name, payload) => eventsB.push(payload),
      frameOrigin: () => () => {},
    })
    owner.supervisor
      .acquire('/vault/a\0sample\0a.md', {
        cwd: userData,
        argv: () => [process.execPath, '-e', 'setTimeout(() => {}, 10000)'],
        env: () => process.env,
      })
      .catch(() => {})
    expect(eventsA).toHaveLength(1)
    expect(eventsB).toHaveLength(0)
    await a.close(async () => {})
    await a.close(async () => {})
    expect(a.isLive()).toBe(false)
    expect(eventsA).toHaveLength(1)
    await b.close(async () => {})
    await owner.supervisor.dispose()
  })

  test('leases duplicate frame origins to the live community attachment only', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'holi-community-owner-'))
    roots.push(userData)
    const owner = communityOwner({ userData })
    const frames = createFrameOrigins()
    const origin = 'holi-plugin://community'
    const adapter = { emit: () => {}, frameOrigin: (value: string) => frames.acquire(value) }
    const a = owner.attach('/vault/a', 'a', adapter)
    const b = owner.attach('/vault/b', 'b', adapter)
    const leaseA = a.isLive() ? adapter.frameOrigin(origin) : () => {}
    const leaseB = b.isLive() ? adapter.frameOrigin(origin) : () => {}
    expect(frames.origins.has(origin)).toBe(true)
    await a.close(async () => {})
    leaseA()
    expect(frames.origins.has(origin)).toBe(true)
    const replacement = owner.attach('/vault/a', 'a2', adapter)
    const leaseReplacement = replacement.isLive() ? adapter.frameOrigin(origin) : () => {}
    leaseB()
    expect(frames.origins.has(origin)).toBe(true)
    await replacement.close(async () => {})
    leaseReplacement()
    expect(frames.origins.has(origin)).toBe(false)
    await b.close(async () => {})
    await owner.supervisor.dispose()
  })

  test('rejected mutations notify safely and leave later work runnable', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'holi-community-owner-'))
    roots.push(userData)
    const owner = communityOwner({ userData })
    let notified = 0
    const attachment = owner.attach('/vault/rejected', 'rejected', {
      emit: () => {},
      frameOrigin: () => () => {},
    })
    attachment.observeMutations(async () => {
      notified++
    })
    await expect(
      owner.mutate(async () => {
        throw new Error('expected failure')
      }),
    ).rejects.toThrow('expected failure')
    let laterWorkRan = false
    await owner.mutate(async () => {
      laterWorkRan = true
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(laterWorkRan).toBe(true)
    expect(notified).toBeGreaterThan(0)
    await attachment.close(async () => {})
    await owner.supervisor.dispose()
  })

  test('production activation can refresh after mutation and dispose without deadlock', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'holi-community-owner-'))
    roots.push(userData)
    const vaults = [join(userData, 'vault-a'), join(userData, 'vault-b')]
    await Promise.all(
      vaults.map((vault) => mkdir(join(vault, '.holi/settings'), { recursive: true })),
    )
    const snapshots: (((snapshot: never) => void) | undefined)[] = []
    const emitted = [0, 0]
    const disposers = await Promise.all(
      vaults.map((vault, index) =>
        communityMain.activate!({
          userData,
          root: vault,
          remote: `owner/production-test-${index}`,
          binDir: () => join(userData, `production-test-${index}`, 'bin'),
          githubToken: null,
          register: () => () => {},
          hear: () => () => {},
          on: () => () => {},
          emit: () => {
            emitted[index]!++
          },
          frameOrigin: () => () => {},
          onSnapshot: (callback: (snapshot: never) => void) => {
            snapshots[index] = callback
            return () => {}
          },
        } as unknown as PluginCtx),
      ),
    )
    const owner = communityOwner({ userData })
    await owner.mutate(async () => {})
    expect(emitted.every((count) => count > 0)).toBe(true)
    await Promise.race([
      disposers[0]!(),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('dispose timed out')), 1000),
      ),
    ])
    await owner.mutate(async () => {})
    expect(emitted[1]).toBeGreaterThan(emitted[0]!)
    snapshots[1]?.({ files: [] } as never)
    await disposers[1]!()
    await owner.supervisor.dispose()
  })

  test('failed attachment cleanup retains its machine agent drain until proven', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'holi-community-owner-'))
    roots.push(userData)
    const owner = communityOwner({ userData })
    let proven = false
    const drainAgents = async () => {
      if (!proven) throw new Error('agent drain unproven')
    }
    const attachment = owner.attach('/vault/a', 'a', {
      emit: () => {},
      frameOrigin: () => () => {},
      drainAgents,
    })
    await expect(
      attachment.close(async () => {
        throw new Error('cleanup failed')
      }),
    ).rejects.toThrow('cleanup failed')
    await expect(owner.drainAgents('sample')).rejects.toThrow('agent drain unproven')

    const otherVault = owner.attach('/vault/b', 'b', {
      emit: () => {},
      frameOrigin: () => () => {},
      drainAgents: async () => {},
    })
    const replacement = owner.attach('/vault/a', 'a-replacement', {
      emit: () => {},
      frameOrigin: () => () => {},
    })
    await expect(owner.drainAgents('sample')).rejects.toThrow('agent drain unproven')
    proven = true
    await owner.drainAgents('sample')
    await replacement.close(async () => {})
    await otherVault.close(async () => {})
    await owner.supervisor.dispose()
  })

  test('notifies every attachment and closes admission before draining work', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'holi-community-owner-'))
    roots.push(userData)
    const owner = communityOwner({ userData })
    let notificationsA = 0
    let notificationsB = 0
    const a = owner.attach('/vault/a', 'a', { emit: () => {}, frameOrigin: () => () => {} })
    const b = owner.attach('/vault/b', 'b', { emit: () => {}, frameOrigin: () => () => {} })
    a.observeMutations(async () => {
      notificationsA++
    })
    b.observeMutations(async () => {
      notificationsB++
    })
    await owner.mutate(async () => {})
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(notificationsA).toBe(1)
    expect(notificationsB).toBe(1)

    let release!: () => void
    let entered!: () => void
    const enteredWork = new Promise<void>((resolve) => {
      entered = resolve
    })
    const blocked = new Promise<void>((resolve) => {
      release = resolve
    })
    const running = a.run(async () => {
      entered()
      await blocked
    })
    await enteredWork
    let cleanupCount = 0
    const closing = a.close(async () => {
      cleanupCount++
    })
    expect(a.isLive()).toBe(false)
    await expect(a.run(async () => {})).rejects.toThrow('closed')
    const sameClose = a.close(async () => {
      cleanupCount++
    })
    expect(() =>
      owner.attach('/vault/a', 'a-new', { emit: () => {}, frameOrigin: () => () => {} }),
    ).toThrow('already active')
    release()
    await Promise.all([running, closing, sameClose])
    expect(cleanupCount).toBe(1)
    const reopened = owner.attach('/vault/a', 'a-new', {
      emit: () => {},
      frameOrigin: () => () => {},
    })
    await reopened.close(async () => {})
    await b.close(async () => {})
    await owner.supervisor.dispose()
  })
})
