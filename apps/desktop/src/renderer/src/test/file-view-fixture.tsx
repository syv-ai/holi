import {
  emptyVaultSnapshot,
  type MdxDiagnostic,
  type MdxExternalResourceState,
  type MdxExecutionIntent,
  type MdxExecutionRef,
  type MdxExecutionState,
} from '@holi/shared'
import { createStore, Provider } from 'jotai'
import { afterEach, vi } from 'vitest'
import { render, waitFor } from '@/test/render'
import { coreContributionAtom } from '@/state/plugins'
import { vimCodeEditingAtom } from '@/state/preferences'
import { activeRemoteAtom, openedRemoteAtom, snapshotAtom } from '@/state/vaults'
import { sessionAtom } from '@/state/session'
import { FileView } from '@/features/files/file-view'
import { HostHintLayer } from '@/features/shell/host-hint-layer'
import { useShortcutDispatcher } from '@/hooks/use-shortcuts'

export let lastStore: ReturnType<typeof createStore>
export const compiledGeneration = new Map<string, number>()
export const read = vi.fn()
export const write = vi.fn()
export const readForDisplay = vi.fn(async (_input?: unknown) => ({
  text: '',
  receipt: null as string | null,
}))
export const binaryRead = vi.fn(async (_input: unknown) => new Uint8Array([1, 2, 3]))
export const fingerprintForDisplay = vi.fn(async (_input: unknown) => ({
  fingerprint: '',
  receipt: null as string | null,
  revision: null as string | null,
}))
export const acknowledgeDisplay = vi.fn(async (_input: unknown) => ({}))
export const htmlAcquire = vi.fn(async (_input: unknown) => ({
  nonce: 'html-visit',
  url: 'holi-page://page',
}))
export const htmlState = vi.fn(async (_input: unknown) => ({ fingerprint: null as string | null }))
export const htmlRelease = vi.fn(async (_input: unknown) => ({ ok: true as const }))
export const move = vi.fn()
export const commitNow = vi.fn()
export const historyList = vi.fn()
export const fileDiff = vi.fn()
export const mdxStatus = vi.fn()
export const mdxApprove = vi.fn()
export const mdxRevoke = vi.fn()
export const mdxCompile = vi.fn<
  (input: { lease: string; generation: number; source: string }) => Promise<MdxDiagnostic[]>
>(async () => [])
export const mdxCompileModules = vi.fn<
  (input: { lease: string; generation: number; source: string }) => Promise<{
    diagnostics: MdxDiagnostic[]
    artifact?: { id: string; generation: number }
  }>
>(async ({ generation }) => ({ diagnostics: [], artifact: { id: 'fixture-artifact', generation } }))
export const mdxPresentExecution = vi.fn<(input: MdxExecutionIntent) => Promise<MdxExecutionState>>(
  async () => ({ kind: 'ready' }),
)
export const mdxExecutionState = vi.fn<(input: MdxExecutionRef) => Promise<MdxExecutionState>>(
  async () => ({ kind: 'ready' }),
)
export const mdxAcquire = vi.fn<
  (input: { remote: string; path: string; context: string }) => Promise<{ lease: string }>
>(async () => ({ lease: 'test-lease' }))
export const mdxCancel = vi.fn<
  (input: { lease: string; generation: number }) => Promise<{ ok: true }>
>(async () => ({ ok: true }))
const mdxRelease = vi.fn<(input: { lease: string }) => Promise<{ ok: true }>>(async () => ({
  ok: true,
}))
export const mdxResources = vi.fn(
  async ({ lease }: { lease: string }): Promise<MdxExternalResourceState> => ({
    generation: compiledGeneration.get(lease) ?? 0,
    pending: [],
    approved: [],
  }),
)
export const mdxAllow =
  vi.fn<(input: { lease: string; requestId: string }) => Promise<{ ok: true }>>()
export const mdxDeny =
  vi.fn<(input: { lease: string; requestId: string }) => Promise<{ ok: true }>>()
export const mdxRevokeResource =
  vi.fn<(input: { lease: string; grantId: string }) => Promise<{ ok: true }>>()

vi.mock('@/lib/trpc', () => ({
  trpc: {
    htmlPages: {
      acquire: { mutate: (input: unknown) => htmlAcquire(input) },
      state: { query: (input: unknown) => htmlState(input) },
      release: { mutate: (input: unknown) => htmlRelease(input) },
    },
    subscriptions: {
      readForDisplay: { query: (input: unknown) => readForDisplay(input) },
      fingerprintForDisplay: { query: (input: unknown) => fingerprintForDisplay(input) },
      acknowledgeDisplay: { mutate: (input: unknown) => acknowledgeDisplay(input) },
    },
    files: { read: { query: (input: unknown) => binaryRead(input) } },
    notes: {
      read: { query: (input: unknown) => read(input) },
      write: { mutate: (input: unknown) => write(input) },
      move: { mutate: (input: unknown) => move(input) },
    },
    sync: {
      commitNow: { mutate: () => commitNow() },
    },
    vaults: {
      snapshot: { query: async () => emptyVaultSnapshot() },
    },
    github: {
      fileContributors: { query: () => Promise.resolve([]) },
    },
    history: {
      list: { query: (input: unknown) => historyList(input) },
      fileDiff: { query: (input: unknown) => fileDiff(input) },
    },
    mdxTrust: {
      status: { query: (input: unknown) => mdxStatus(input) },
      approve: { mutate: (input: unknown) => mdxApprove(input) },
      revoke: { mutate: (input: unknown) => mdxRevoke(input) },
      compile: {
        mutate: (input: { lease: string; generation: number; source: string }) => {
          compiledGeneration.set(input.lease, input.generation)
          return mdxCompile(input)
        },
      },
      compileModules: {
        mutate: (input: { lease: string; generation: number; source: string }) => {
          compiledGeneration.set(input.lease, input.generation)
          return mdxCompileModules(input)
        },
      },
      presentExecution: { mutate: (input: MdxExecutionIntent) => mdxPresentExecution(input) },
      executionState: { query: (input: MdxExecutionRef) => mdxExecutionState(input) },
      externalResources: { query: (input: { lease: string }) => mdxResources(input) },
      approveExternalResource: {
        mutate: (input: { lease: string; requestId: string }) => mdxAllow(input),
      },
      rejectExternalResource: {
        mutate: (input: { lease: string; requestId: string }) => mdxDeny(input),
      },
      revokeExternalResource: {
        mutate: (input: { lease: string; grantId: string }) => mdxRevokeResource(input),
      },
      acquireDiagnosticsLease: {
        mutate: (input: Parameters<typeof mdxAcquire>[0]) => mdxAcquire(input),
      },
      cancelCompile: { mutate: (input: { lease: string; generation: number }) => mdxCancel(input) },
      releaseDiagnosticsLease: { mutate: (input: { lease: string }) => mdxRelease(input) },
    },
  },
}))

afterEach(() => {
  read.mockReset()
  readForDisplay.mockReset().mockResolvedValue({ text: '', receipt: null })
  binaryRead.mockReset().mockResolvedValue(new Uint8Array([1, 2, 3]))
  fingerprintForDisplay
    .mockReset()
    .mockResolvedValue({ fingerprint: '', receipt: null, revision: null })
  acknowledgeDisplay.mockClear()
  htmlAcquire.mockReset().mockResolvedValue({ nonce: 'html-visit', url: 'holi-page://page' })
  htmlState.mockReset().mockResolvedValue({ fingerprint: null })
  htmlRelease.mockReset().mockResolvedValue({ ok: true })
  write.mockReset()
  move.mockReset()
  commitNow.mockReset()
  historyList.mockReset()
  fileDiff.mockReset()
  mdxStatus.mockReset()
  mdxApprove.mockReset()
  mdxRevoke.mockReset()
  vi.unstubAllGlobals()
  compiledGeneration.clear()
  mdxCompile.mockReset()
  mdxCompileModules.mockReset().mockImplementation(async ({ generation }) => ({
    diagnostics: [],
    artifact: { id: 'fixture-artifact', generation },
  }))
  mdxPresentExecution.mockReset().mockResolvedValue({ kind: 'ready' })
  mdxExecutionState.mockReset().mockResolvedValue({ kind: 'ready' })
  mdxResources.mockReset()
  mdxAllow.mockReset()
  mdxDeny.mockReset()
  mdxRevokeResource.mockReset()
  mdxAcquire.mockReset()
  mdxCancel.mockReset()
  mdxRelease.mockReset()
})

function HintKeys() {
  useShortcutDispatcher()
  return <HostHintLayer scopeKey="fixture:file" />
}

export function createFileViewStore(path: string, vimEnabled?: boolean) {
  const store = createStore()
  lastStore = store
  store.set(activeRemoteAtom, 'syv-ai/site')
  store.set(openedRemoteAtom, 'syv-ai/site')
  store.set(sessionAtom, { login: 'fixture-user' })
  if (vimEnabled !== undefined) store.set(vimCodeEditingAtom, vimEnabled)
  store.set(snapshotAtom, {
    ...emptyVaultSnapshot(),
    files: [{ path, updatedAt: '2026-10-23T10:00:00Z' }],
  })
  return store
}

export function setup(path: string, claims = false, vimEnabled = false, hints = false) {
  const store = createFileViewStore(path, vimEnabled)
  if (claims) {
    store.set(coreContributionAtom, {
      surfaces: [],
      rail: [],
      claims: [
        {
          match: (p: string) => p.endsWith('.pdf'),
          view: ({ path: p }: { path: string }) => <p>Claimed {p}</p>,
        },
      ],
    })
  }
  return render(
    <Provider store={store}>
      <FileView path={path} />
      {hints ? <HintKeys /> : null}
    </Provider>,
  )
}

export async function typeInto(text: string) {
  const content = await waitFor(() => {
    const node = document.querySelector<HTMLElement>('.cm-content')
    if (node === null) throw new Error('no editor yet')
    return node
  })
  const { EditorView } = await import('@codemirror/view')
  const view = EditorView.findFromDOM(content)!
  view.dispatch({
    changes: { from: 0, to: view.state.doc.length, insert: text },
  })
}
