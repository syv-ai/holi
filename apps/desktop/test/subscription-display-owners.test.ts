import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import { describe, expect, it } from 'vitest'
import { createPluginHost, type OpenVault } from '../src/main/plugin-host/host'
import type { PluginCtx } from '../src/main/plugin-api'
import { createSubscriptionDisplayOwners } from '../src/main/vault/subscription-display-owners'

const context = { remote: 'test/vault', root: '/managed/vault', path: 'slides.deck' }

describe('subscription display owners', () => {
  it('resolves only the exact owner context and keeps live guards revocable', () => {
    const owners = createSubscriptionDisplayOwners()
    const owner = owners.issue({ ...context, valid: () => true })
    expect(owners.resolve('invented', context)).toBeNull()
    for (const changed of [
      { remote: 'other/vault' },
      { root: '/replacement/vault' },
      { path: 'other.deck' },
    ])
      expect(owners.resolve(owner.token, { ...context, ...changed })).toBeNull()
    const guard = owners.resolve(owner.token, context)!
    expect(guard()).toBe(true)
    owner.dispose()
    owner.dispose()
    expect(guard()).toBe(false)
    expect(owners.resolve(owner.token, context)).toBeNull()
  })

  it.each(['invalid', 'exception'])(
    'permanently retires an owner whose callback reports %s',
    (failure) => {
      const owners = createSubscriptionDisplayOwners()
      let live = true
      const owner = owners.issue({
        ...context,
        valid: () => {
          if (!live && failure === 'exception') throw new Error('retired')
          return live
        },
      })
      const guard = owners.resolve(owner.token, context)!
      live = false
      expect(guard()).toBe(false)
      live = true
      expect(guard()).toBe(false)
      expect(owners.resolve(owner.token, context)).toBeNull()
    },
  )

  it('bounds abandoned registrations without leaving evicted guards usable', () => {
    const owners = createSubscriptionDisplayOwners()
    const first = owners.issue({ ...context, valid: () => true })
    const guard = owners.resolve(first.token, context)!
    let newest = first
    for (let i = 0; i < 2048; i++) newest = owners.issue({ ...context, valid: () => true })
    expect(guard()).toBe(false)
    expect(owners.resolve(first.token, context)).toBeNull()
    expect(owners.resolve(newest.token, context)?.()).toBe(true)
  })
})

describe('plugin display owner registration', () => {
  it.each([
    'display',
    'window',
    'activation',
    'dispose',
    'navigation',
    'navigation-pending',
    'crash',
    'destroyed',
    'child',
    'same-document',
  ] as const)('scopes captured guards to their %s lifetime', async (change) => {
    const root = await mkdtemp(join(tmpdir(), 'subscription-owner-host-'))
    const owners = createSubscriptionDisplayOwners()
    let context: PluginCtx | undefined
    let destroyed = false
    const contents = Object.assign(new EventEmitter(), { isDestroyed: () => false })
    const window = {
      isDestroyed: () => destroyed,
      webContents: contents,
    } as unknown as BrowserWindow
    const vault: OpenVault = {
      remote: 'test/vault',
      root,
      pause: () => {},
      resume: () => {},
      drainSync: async () => {},
      commitNow: async () => null,
      repo: { head: async () => null },
    }
    const host = createPluginHost({
      plugins: [
        {
          info: { id: 'display-test', label: 'Display test', default: true },
          activate: (ctx) => {
            context = ctx
            return () => {}
          },
        },
      ],
      registry: { register: () => () => {} },
      userData: root,
      coreSeeds: [],
      active: () => vault,
      rootFor: async () => root,
      events: { send: () => {}, listen: () => () => {}, liveRemote: () => host.displayed() },
      openAppDoor: () => {
        throw new Error('not used')
      },
      route: () => () => {},
      binDir: () => '/holi/bin',
      unaskedBinDir: async () => '/holi/bin',
      githubToken: () => null,
      frameOrigin: () => () => {},
      notify: () => false,
      focused: () => false,
      window: () => window,
      issueSubscriptionDisplayOwner: (input) => owners.issue(input),
    })
    try {
      host.setDisplayed(vault.remote)
      await host.reconcile(vault, 'open')
      expect(context).toBeDefined()
      const owner = context!.issueSubscriptionDisplayOwner({
        path: 'slides.deck',
        valid: () => true,
      })
      const guard = owners.resolve(owner.token, {
        remote: vault.remote,
        root,
        path: 'slides.deck',
      })!
      expect(guard()).toBe(true)
      if (change === 'display') {
        host.setDisplayed('other/vault')
        host.setDisplayed(vault.remote)
      } else if (change === 'window') destroyed = true
      else if (change === 'activation') context!.invalidateActivation()
      else if (
        change === 'navigation' ||
        change === 'navigation-pending' ||
        change === 'child' ||
        change === 'same-document'
      ) {
        contents.emit('did-start-navigation', {
          isMainFrame: change !== 'child',
          isSameDocument: change === 'same-document',
        })
        if (change === 'navigation') {
          contents.emit('did-navigate', {}, 'file:///holi/index.html', -1, '')
          const replacement = context!.issueSubscriptionDisplayOwner({
            path: 'slides.deck',
            valid: () => true,
          })
          expect(
            owners.resolve(replacement.token, {
              remote: vault.remote,
              root,
              path: 'slides.deck',
            })?.(),
          ).toBe(true)
        }
      } else if (change === 'crash') {
        contents.emit('render-process-gone', {}, { reason: 'crashed' })
        contents.emit('did-navigate', {}, 'file:///holi/index.html', -1, '')
      } else if (change === 'destroyed') contents.emit('destroyed')
      else owner.dispose()
      expect(guard()).toBe(change === 'child' || change === 'same-document')
    } finally {
      await host.stopAll()
      await rm(root, { recursive: true, force: true })
    }
  })
})
