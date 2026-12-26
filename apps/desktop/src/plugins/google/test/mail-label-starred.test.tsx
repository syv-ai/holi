import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { atom } from 'jotai'
import { expect, test, vi } from 'vitest'
import { installFakeHoli } from '@/test/fake-holi'
import { useMail } from '../renderer/mail/use-mail'

const { labelled } = vi.hoisted(() => ({ labelled: vi.fn() }))
vi.mock('@/plugin-api', () => ({
  activeRemoteAtom: atom('owner/vault'),
  activeRemoteRevisionValueAtom: atom(0),
  toast: { error: vi.fn(), dismiss: vi.fn() },
}))
vi.mock('../renderer/account', () => ({
  googleAccountRevisionAtom: atom(0),
  mailContinuityAtom: atom(null),
  useGoogleAccount: () => ({ loading: false, readError: false, currentSub: 'account-a' }),
}))
vi.mock('../renderer/google-cap', () => ({
  googleCap: {
    mailLabelThreads: labelled,
    contacts: async () => [],
    sendAs: async () => [],
    scheduled: async () => [],
    mailCounts: async () => ({ unread: 0, total: 0 }),
  },
}))
const watchNotFound = () => () => undefined
vi.mock('../renderer/mail/use-mail-thread', () => ({
  useMailThread: () => ({ id: null, watchNotFound }),
}))
vi.mock('../renderer/use-mail-markers', () => ({ useMailMarkers: () => ({}) }))
vi.mock('../renderer/use-mail-marker-actions', () => ({ useMailMarkerActions: () => ({}) }))

test('personal labels in Starred request starred mail across inbox and archive', async () => {
  const holi = installFakeHoli()
  try {
    labelled.mockResolvedValue({
      threads: [],
      nextPageToken: null,
      syncedAt: new Date().toISOString(),
    })
    const { result } = renderHook(() => useMail('account-a'))
    act(() => {
      result.current.setFolder('starred')
      result.current.setLabel('fyi')
      result.current.reportVisibleRowCount(10)
    })
    await waitFor(() => expect(result.current.list.kind).toBe('ready'))
    expect(labelled).toHaveBeenCalledWith('owner/vault', {
      expectedAccountSub: 'account-a',
      label: 'fyi',
      mailbox: 'all',
      starred: true,
      unread: undefined,
      limit: 10,
    })
  } finally {
    cleanup()
    holi.restore()
  }
})
