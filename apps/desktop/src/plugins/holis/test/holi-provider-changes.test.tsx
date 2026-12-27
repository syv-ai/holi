import { act, render, screen, within } from '@/test/render'
import { Provider, createStore, useAtomValue } from 'jotai'
import { afterEach, expect, test, vi } from 'vitest'
import { activeRemoteAtom, loadVaultSettingsAtom } from '@/plugin-api'
import { resolveVaultSettings, type AgentProviderId } from '@holi/shared'
import { ApproveHoliDialog } from '../renderer/approve-holi-dialog'
import { Memory } from '../renderer/holi-settings-memory'
import { holisRenderer } from '../renderer'
import { holisAtom, loadHolisAtom, pendingApprovalAtom, type HoliSummary } from '../renderer/state'

const service = vi.hoisted(() => ({
  provider: 'codex' as AgentProviderId,
  name: 'Proposal',
  hold: null as null | { started: () => void; wait: Promise<void> },
}))

vi.mock('@/lib/trpc', () => ({
  trpc: {
    settings: {
      read: {
        query: async () =>
          resolveVaultSettings(
            {
              app: null,
              appLocal: `agentProvider: ${service.provider}`,
              plugins: null,
              pluginsLocal: null,
            },
            [],
          ),
      },
    },
    cap: {
      run: {
        mutate: async ({ name }: { name: string }) => {
          if (name === 'holis.files')
            return { soul: '', soulHash: 's', memory: '', memoryHash: 'm', topics: [] }
          if (name !== 'holis.list') throw new Error(`Unexpected capability: ${name}`)
          const provider = service.provider
          const holiName = service.name
          const held = service.hold
          service.hold = null
          held?.started()
          await held?.wait
          return [
            {
              id: 'proposal',
              path: '.holi/holis/proposal/holi.yaml',
              dir: '.holi/holis/proposal',
              local: false,
              folder: true,
              name: holiName,
              status: 'new',
              provider,
              accepts: [],
              allow: [],
              soul: 'Do it.',
              unknownKeys: [],
              fingerprint: `f-${provider}`,
              runs: [],
              agentRun:
                provider === 'codex'
                  ? { holiCommands: false, beyondRules: 'refused', reports: 'last-message' }
                  : { holiCommands: true, beyondRules: 'asks', reports: 'command' },
            } satisfies HoliSummary,
          ]
        },
      },
    },
  },
}))

const cleanups: (() => void)[] = []
afterEach(() => {
  cleanups.splice(0).forEach((off) => off())
  service.hold = null
})

function MemorySnapshot() {
  const holis = useAtomValue(holisAtom)
  return (
    <section aria-label="Memory">
      {holis.map((holi) => (
        <div key={holi.id}>
          <h2>{holi.name}</h2>
          <Memory holi={holi} onError={() => {}} />
        </div>
      ))}
    </section>
  )
}

async function open() {
  service.provider = 'codex'
  service.name = 'Proposal'
  const store = createStore()
  store.set(activeRemoteAtom, 'o/vault')
  await store.set(loadVaultSettingsAtom, { force: true })
  const off = holisRenderer.vault!('o/vault', store)
  cleanups.push(off)
  await store.set(loadHolisAtom)
  const holi = store.get(holisAtom)[0]!
  store.set(pendingApprovalAtom, { holi })
  render(
    <Provider store={store}>
      <MemorySnapshot />
      <ApproveHoliDialog />
    </Provider>,
  )
  await screen.findByLabelText('Remember something')
  return store
}

function notices(expected: boolean) {
  const memory = within(screen.getByRole('region', { name: 'Memory', hidden: true }))
  const approval = within(screen.getByRole('dialog'))
  if (expected) {
    expect(memory.getByRole('note', { hidden: true })).toHaveTextContent('cannot add to it')
    expect(approval.getByRole('note')).toBeTruthy()
  } else {
    expect(memory.queryByRole('note', { hidden: true })).toBeNull()
    expect(approval.queryByRole('note')).toBeNull()
  }
}

async function change(store: ReturnType<typeof createStore>, provider: AgentProviderId) {
  await act(async () => {
    service.provider = provider
    await store.set(loadVaultSettingsAtom, { force: true })
  })
}

function holdResponse() {
  let release!: () => void
  let started!: () => void
  const requested = new Promise<void>((resolve) => {
    started = resolve
  })
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  service.hold = { started, wait }
  return { requested, release }
}

test('memory and an open approval follow the default provider in both directions', async () => {
  const store = await open()
  notices(true)
  await change(store, 'claude')
  notices(false)
  await change(store, 'codex')
  notices(true)
  await change(store, 'pi')
  notices(false)
})

test('an older response cannot restore the wrong provider notices', async () => {
  const store = await open()
  await change(store, 'claude')
  notices(false)
  const old = holdResponse()
  let pending!: Promise<void>
  await act(async () => {
    pending = store.set(loadHolisAtom)
    await old.requested
  })
  await change(store, 'codex')
  await change(store, 'claude')
  notices(false)
  await change(store, 'codex')
  notices(true)
  await act(async () => {
    old.release()
    await pending
  })
  notices(true)
})

test('returning to the same provider does not accept its superseded list response', async () => {
  const store = await open()
  const old = holdResponse()
  let pending!: Promise<void>
  await act(async () => {
    pending = store.set(loadHolisAtom)
    await old.requested
  })
  await change(store, 'claude')
  service.name = 'Updated proposal'
  await change(store, 'codex')
  expect(screen.getByRole('heading', { name: 'Updated proposal', hidden: true })).toBeTruthy()
  await act(async () => {
    old.release()
    await pending
  })
  expect(screen.getByRole('heading', { name: 'Updated proposal', hidden: true })).toBeTruthy()
  notices(true)
})

test.each(['same vault', 'another vault and back'] as const)(
  'a response from a closed lifecycle cannot replace the fresh snapshot: %s',
  async (destination) => {
    const store = await open()
    const old = holdResponse()
    let pending!: Promise<void>
    await act(async () => {
      pending = store.set(loadHolisAtom)
      await old.requested
      cleanups.pop()!()
      if (destination === 'another vault and back') {
        store.set(activeRemoteAtom, 'o/other')
        const offOther = holisRenderer.vault!('o/other', store)
        offOther()
        store.set(activeRemoteAtom, 'o/vault')
      }
      service.provider = 'claude'
      await store.set(loadVaultSettingsAtom, { force: true })
      cleanups.push(holisRenderer.vault!('o/vault', store))
      await store.set(loadHolisAtom)
      expect(store.get(pendingApprovalAtom)).toBeNull()
      store.set(pendingApprovalAtom, { holi: store.get(holisAtom)[0]! })
    })
    notices(false)
    await act(async () => {
      old.release()
      await pending
    })
    notices(false)
  },
)
