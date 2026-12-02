import { createStore, Provider } from 'jotai'
import { act, fireEvent, render, screen, waitFor } from '@/test/render'
import { activeRemoteAtom } from '@/plugin-api'
import { googleCap } from '../renderer/google-cap'
import { googleAccountRevisionAtom } from '../renderer/account'
import { useAttachmentActions, type AttachmentRef } from '../renderer/mail/use-attachment-actions'
import { vi, expect, test } from 'vitest'

const mocks = vi.hoisted(() => ({
  openDocument: vi.fn(),
  agentStart: vi.fn(),
}))

vi.mock('@/plugin-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/plugin-api')>()
  const { atom } = await import('jotai')
  return {
    ...actual,
    openDocumentAtom: atom(null, (_get, _set, path: string) => mocks.openDocument(path)),
    useAgentService: () => ({ start: mocks.agentStart }),
  }
})

vi.mock('../renderer/google-cap', () => ({
  googleCap: { saveAttachment: vi.fn() },
}))

const ref: AttachmentRef = {
  messageId: 'message-1',
  index: 0,
  attachment: { filename: 'private.pdf', mimeType: 'application/pdf', size: 12 },
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function Harness({ onError }: { onError: (error: unknown) => void }) {
  const actions = useAttachmentActions()
  return (
    <>
      <button onClick={() => void actions.open(ref).catch(onError)}>Open</button>
      <button onClick={() => void actions.startSession?.(ref).catch(onError)}>Start session</button>
    </>
  )
}

test.each(['open', 'session'] as const)(
  'a delayed attachment save cannot act in a replacement vault (%s)',
  async (action) => {
    const result = deferred<{ path: string }>()
    vi.mocked(googleCap.saveAttachment).mockReturnValue(result.promise)
    mocks.openDocument.mockClear()
    mocks.agentStart.mockClear()
    const store = createStore()
    store.set(activeRemoteAtom, 'owner/first')
    const onError = vi.fn()
    render(
      <Provider store={store}>
        <Harness onError={onError} />
      </Provider>,
    )

    fireEvent.click(
      screen.getByRole('button', { name: action === 'open' ? 'Open' : 'Start session' }),
    )
    act(() => store.set(activeRemoteAtom, 'owner/second'))
    await act(async () => result.resolve({ path: 'attachments/private.local.pdf' }))

    await waitFor(() => expect(onError).toHaveBeenCalled())
    expect(mocks.openDocument).not.toHaveBeenCalled()
    expect(mocks.agentStart).not.toHaveBeenCalled()
  },
)

test.each(['open', 'session'] as const)(
  'an account change invalidates a delayed save even when the account changes back (%s)',
  async (action) => {
    const result = deferred<{ path: string }>()
    vi.mocked(googleCap.saveAttachment).mockReturnValue(result.promise)
    mocks.openDocument.mockClear()
    mocks.agentStart.mockClear()
    const store = createStore()
    store.set(activeRemoteAtom, 'owner/first')
    const onError = vi.fn()
    render(
      <Provider store={store}>
        <Harness onError={onError} />
      </Provider>,
    )

    fireEvent.click(
      screen.getByRole('button', { name: action === 'open' ? 'Open' : 'Start session' }),
    )
    act(() => {
      store.set(googleAccountRevisionAtom, (revision) => revision + 1)
      store.set(googleAccountRevisionAtom, (revision) => revision + 1)
    })
    await act(async () => result.resolve({ path: 'attachments/private.local.pdf' }))

    await waitFor(() => expect(onError).toHaveBeenCalled())
    expect(mocks.openDocument).not.toHaveBeenCalled()
    expect(mocks.agentStart).not.toHaveBeenCalled()
  },
)
