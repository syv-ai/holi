import { act, render, screen, waitFor } from '@/test/render'
import userEvent from '@testing-library/user-event'
import { createStore, Provider } from 'jotai'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { UpdateStatus } from '../../../../../main/updates/state'
import { updateStatusAtom } from '@/state/updates'
import { ReadyUpdateDialog } from '../ready-update-dialog'

const ready: UpdateStatus = {
  channel: 'stable',
  supported: true,
  enabled: true,
  version: '1.0.0',
  state: 'ready',
  availableVersion: '1.1.0',
  percent: null,
  lastCheckAt: null,
  checkStartedAt: null,
  lastError: null,
}

function mount(status: UpdateStatus = ready) {
  const store = createStore()
  store.set(updateStatusAtom, status)
  render(
    <Provider store={store}>
      <ReadyUpdateDialog />
    </Provider>,
  )
  return store
}

let sendVisibility: (visible: boolean) => void
let nativeVisible = true
const trpc = vi.fn(async () => ({ ok: true as const, data: undefined }))

beforeEach(() => {
  sendVisibility = () => {}
  nativeVisible = true
  trpc.mockClear()
  vi.stubGlobal('holi', {
    trpc,
    window: {
      onVisible: (cb: (visible: boolean) => void) => {
        sendVisibility = cb
        return () => {}
      },
      isVisible: async () => nativeVisible,
    },
  })
})

afterEach(() => {
  document.querySelectorAll('[role="dialog"]:not([data-slot])').forEach((dialog) => dialog.remove())
  window.localStorage.clear()
  vi.unstubAllGlobals()
})

describe('ReadyUpdateDialog', () => {
  test('shows ready version and saves Later once per version and channel', async () => {
    mount()
    expect(await screen.findByRole('dialog', { name: 'Holi 1.1.0 is ready' })).toBeInTheDocument()
    // The portal is queryable before Radix enables its interactive layer.
    await waitFor(() =>
      expect(
        getComputedStyle(screen.getByRole('button', { name: 'Later' })).pointerEvents,
      ).not.toBe('none'),
    )
    await userEvent.click(screen.getByRole('button', { name: 'Later' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(window.localStorage.getItem('holi:ready-update-dismissed:stable:1.1.0')).toBe('true')

    mount()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    mount({ ...ready, channel: 'dev' })
    expect(await screen.findByRole('dialog', { name: 'Holi 1.1.0 is ready' })).toBeInTheDocument()
  })

  test('waits until another dialog closes before presenting the update prompt', async () => {
    const otherDialog = document.createElement('div')
    otherDialog.setAttribute('role', 'dialog')
    otherDialog.textContent = 'Other dialog'
    document.body.append(otherDialog)
    mount()
    expect(screen.queryByRole('dialog', { name: 'Holi 1.1.0 is ready' })).not.toBeInTheDocument()

    otherDialog.remove()
    expect(await screen.findByRole('dialog', { name: 'Holi 1.1.0 is ready' })).toBeInTheDocument()
  })

  test('blocks another dialog even when it has the same title', async () => {
    const otherDialog = document.createElement('div')
    otherDialog.setAttribute('role', 'dialog')
    otherDialog.textContent = 'Holi 1.1.0 is ready'
    document.body.append(otherDialog)
    mount()
    expect(screen.queryByRole('dialog', { name: 'Holi 1.1.0 is ready' })).not.toBeInTheDocument()

    otherDialog.remove()
    expect(await screen.findByRole('dialog', { name: 'Holi 1.1.0 is ready' })).toBeInTheDocument()
  })

  test('does not focus Later by default when the prompt opens', async () => {
    mount()
    await screen.findByRole('dialog', { name: 'Holi 1.1.0 is ready' })
    expect(screen.getByRole('button', { name: 'Later' })).not.toHaveFocus()
  })

  test('waits for a hidden-at-login native window even when the document is visible', async () => {
    nativeVisible = false
    expect(document.visibilityState).toBe('visible')
    const store = mount()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    sendVisibility(true)
    expect(await screen.findByRole('dialog')).toBeInTheDocument()

    act(() =>
      store.set(updateStatusAtom, { ...ready, state: 'available', lastError: 'download failed' }),
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  test('ignores a stale initial visibility answer after a show event', async () => {
    let answer: (visible: boolean) => void = () => {}
    window.holi.window.isVisible = () => new Promise((resolve) => (answer = resolve))
    mount()
    sendVisibility(true)
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    answer(false)
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  test('keeps the restart actions available beside long scrolling release notes', async () => {
    trpc.mockResolvedValueOnce({
      ok: true,
      data: {
        kind: 'found',
        notes: {
          version: '1.1.0',
          name: 'Holi 1.1.0',
          body: '# Changes\n\n'.concat('A long release note.\n\n'.repeat(100)),
          url: 'https://github.com/syv-ai/holi/releases/tag/v1.1.0',
        },
      },
    })
    mount()
    const dialog = await screen.findByRole('dialog', { name: 'Holi 1.1.0 is ready' })
    expect(dialog).toHaveClass('max-h-[calc(100dvh-2rem)]')
    expect(dialog).toHaveClass('grid-rows-[auto_minmax(0,1fr)_auto]')
    expect(await screen.findByText('A long release note.')).toBeInTheDocument()
    expect(dialog.querySelector('.overflow-y-auto')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Later' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Restart now' })).toBeInTheDocument()
  })

  test('Restart now uses the existing guarded install action', async () => {
    mount()
    await userEvent.click(await screen.findByRole('button', { name: 'Restart now' }))
    await waitFor(() =>
      expect(trpc).toHaveBeenCalledWith({
        path: 'updates.install',
        type: 'mutation',
        input: undefined,
      }),
    )
  })

  test('holds confirmation pending through the guarded install and keeps the prompt on decline', async () => {
    let finishInstall!: (result: Awaited<ReturnType<typeof trpc>>) => void
    mount()
    const restart = await screen.findByRole('button', { name: 'Restart now' })
    // The notes were asked for on open; the next call is the install.
    await waitFor(() =>
      expect(trpc).toHaveBeenCalledWith(expect.objectContaining({ path: 'updates.notes' })),
    )
    trpc.mockReturnValueOnce(
      new Promise((resolve) => {
        finishInstall = resolve
      }),
    )
    await userEvent.click(restart)
    expect(screen.getByRole('button', { name: /Restart now/ })).toBeDisabled()
    expect(screen.getByRole('dialog')).toBeInTheDocument()

    await act(async () => finishInstall({ ok: true, data: false } as never))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Restart now/ })).toBeEnabled()
  })

  test('Escape only closes until the next native visibility opportunity', async () => {
    mount()
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    sendVisibility(false)
    sendVisibility(true)
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
  })

  test('resets an Escape dismissal for a changed candidate', async () => {
    const store = mount()
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    act(() => store.set(updateStatusAtom, { ...ready, channel: 'dev', availableVersion: '1.2.0' }))
    expect(await screen.findByRole('dialog', { name: 'Holi 1.2.0 is ready' })).toBeInTheDocument()
  })

  test('drops a stale ready candidate after changing channels', async () => {
    const store = mount()
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    act(() =>
      store.set(updateStatusAtom, {
        ...ready,
        state: 'checking',
        channel: 'dev',
        availableVersion: null,
      }),
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    act(() => store.set(updateStatusAtom, { ...ready, channel: 'dev', availableVersion: '1.2.0' }))
    expect(await screen.findByRole('dialog', { name: 'Holi 1.2.0 is ready' })).toBeInTheDocument()
  })
})
