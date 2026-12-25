import { describe, expect, it, vi } from 'vitest'
import { emptyVaultSnapshot } from '@holi/shared'
import { CapabilityError } from '../../../main/capabilities/error'
import { createCapabilityRegistry } from '../../../main/capabilities/registry'
import { noCoreServices } from '../../../main/capabilities/services'
import type { GoogleAccountsManager } from '../main/accounts'
import type { GoogleData } from '../main/data'
import type { GoogleSession } from '../main/session'
import {
  disposeGoogleCapabilities,
  googleCapabilities,
  GOOGLE_NAMESPACES,
} from '../main/capabilities'

type Session = { accountSub: string }
type Binding = { session: Session; revision: string; isCurrent: () => boolean }
type Suggestion = { people: { email: string; name: string }[]; limited: boolean; failed: boolean }
const emptySettings = { calendars: {}, imageSenders: [], imagesFromAllSenders: false }

function setup(
  options: {
    ids?: string[]
    onRead?: (id: string) => Promise<Suggestion>
  } = {},
) {
  let ids = options.ids ?? ['anchor', 'other']
  let bindings = new Map<string, Binding>()
  const reads: string[] = []
  for (const id of ids) {
    const binding: Binding = {
      session: { accountSub: id },
      revision: `${id}-revision`,
      isCurrent: () => bindings.get(id) === binding,
    }
    bindings.set(id, binding)
  }
  const accounts = {
    list: (remote: string) => (remote === 'vault/a' ? ids.map((sub) => ({ sub })) : []),
    bindingFor: async (remote: string, id: string) =>
      remote === 'vault/a' ? (bindings.get(id) ?? null) : null,
  } as unknown as GoogleAccountsManager
  const dataForSession = vi.fn((session: GoogleSession) => {
    const id = session.accountSub
    if (!id) throw new Error('an account is required')
    const data = {
      guestSuggestions: async () => {
        reads.push(id)
        return (
          options.onRead?.(id) ?? {
            people: [{ email: `${session.accountSub}@example.com`, name: '' }],
            limited: false,
            failed: false,
          }
        )
      },
    }
    return data as unknown as GoogleData
  })
  const registry = createCapabilityRegistry()
  const capabilities = googleCapabilities({
    sendQuestion: async () => {},
    accounts,
    dataFor: async () => null,
    dataForSession,
    settings: { read: async () => emptySettings, write: async () => {} },
  })
  registry.register(GOOGLE_NAMESPACES, capabilities)
  const run = (door: 'ui' | 'cli' | 'app', params: unknown, remote = 'vault/a') =>
    registry.run(
      'google.guestSuggestions',
      door,
      {
        remote,
        root: remote,
        bundle: null,
        snapshot: async () => emptyVaultSnapshot(),
        claims: async () => [],
        core: noCoreServices(),
      },
      params,
    )
  return {
    run,
    ids: (next: string[]) => {
      ids = next
    },
    bindings,
    reads,
    dataForSession,
    dispose: () => disposeGoogleCapabilities(capabilities),
  }
}

describe('google.guestSuggestions', () => {
  it('merges suggestions from every linked account, not just the anchor', async () => {
    const rig = setup({
      onRead: async (id) => ({
        people: [{ email: 'shared@example.com', name: id === 'other' ? 'Other' : '' }],
        limited: id === 'other',
        failed: false,
      }),
    })
    const result = await rig.run('ui', { expectedAccountSub: 'anchor' })
    expect(result.value).toEqual({
      people: [{ email: 'shared@example.com', name: 'Other' }],
      limited: true,
      failed: false,
    })
    expect(rig.reads).toEqual(['anchor', 'other'])
  })

  it('requires an owned anchor and is unavailable at the CLI and app doors', async () => {
    const rig = setup()
    await expect(rig.run('ui', { expectedAccountSub: 'stranger' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
    await expect(rig.run('ui', { expectedAccountSub: 'anchor' }, 'vault/b')).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
    await expect(rig.run('cli', { expectedAccountSub: 'anchor' })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    })
    await expect(rig.run('app', { expectedAccountSub: 'anchor' })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    })
    expect(rig.reads).toEqual([])
  })

  it.each(['unlink', 'reconnect', 'replace', 'add', 'dispose'])(
    'rejects stale results after %s during a pending account read',
    async (change) => {
      let finish!: (value: Suggestion) => void
      const rig = setup({
        onRead: () =>
          new Promise<Suggestion>((resolve) => {
            finish = resolve
          }),
      })
      const pending = rig.run('ui', { expectedAccountSub: 'anchor' })
      await vi.waitFor(() => expect(rig.reads).toContain('anchor'))
      if (change === 'unlink') rig.ids(['other'])
      if (change === 'add') rig.ids(['anchor', 'other', 'new'])
      if (change === 'reconnect' || change === 'replace') {
        const binding = rig.bindings.get('anchor')!
        rig.bindings.set('anchor', { ...binding, revision: 'new-revision' })
      }
      if (change === 'dispose') rig.dispose()
      finish({ people: [], limited: false, failed: false })
      await expect(pending).rejects.toBeInstanceOf(CapabilityError)
    },
  )
})
