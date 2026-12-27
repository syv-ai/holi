import { act, renderHook } from '@testing-library/react'
import { atom } from 'jotai'
import { expect, test, vi } from 'vitest'
import { useMail } from '../renderer/mail/use-mail'

vi.mock('@/plugin-api', () => ({ activeRemoteAtom: atom('owner/vault') }))
vi.mock('../renderer/google-cap', () => ({
  googleCap: {
    contacts: async () => [],
    sendAs: async () => [],
    scheduled: async () => [],
    drafts: async () => [],
  },
}))
const listOptions = vi.hoisted(() => vi.fn())
vi.mock('../renderer/mail/use-mail-list', () => ({
  useMailList: (options: unknown) => {
    listOptions(options)
    return {
      list: { kind: 'ready', threads: [] },
      reportError: () => undefined,
      scope: 'test',
      enabled: true,
    }
  },
}))
vi.mock('../renderer/mail/use-mail-thread', () => ({
  useMailThread: () => ({ id: null }),
}))
vi.mock('../renderer/use-mail-markers', () => ({ useMailMarkers: () => ({}) }))
vi.mock('../renderer/use-mail-marker-actions', () => ({ useMailMarkerActions: () => ({}) }))

test('Drafts search queries Gmail drafts instead of the inbox', () => {
  const { result } = renderHook(() => useMail('account-a'))
  act(() => result.current.setFolder('drafts'))
  act(() => result.current.search('project'))

  const options = listOptions.mock.calls.at(-1)?.[0] as {
    drafts: boolean
    supported: boolean
    params: { mailbox: string; query?: string }
  }
  expect(options).toMatchObject({
    drafts: false,
    supported: false,
    params: { mailbox: 'all', query: 'project in:drafts' },
  })
})

test('choosing a personal label clears Gmail search and a new Gmail search clears the label', () => {
  const { result } = renderHook(() => useMail('account-a'))
  act(() => result.current.search('from:ada@example.com'))
  expect(result.current.searching).toBe(true)
  act(() => result.current.setLabel('fyi'))
  expect(result.current.searching).toBe(false)
  expect(result.current.searchQuery).toBe('')
  expect(result.current.label).toBe('fyi')
  act(() => result.current.search('has:attachment'))
  expect(result.current.label).toBeNull()
  expect(result.current.searchQuery).toBe('has:attachment')
})
