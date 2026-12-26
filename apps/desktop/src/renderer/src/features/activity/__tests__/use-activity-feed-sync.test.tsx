import { act } from '@testing-library/react'
import { createStore, Provider } from 'jotai'
import { expect, test, vi } from 'vitest'

import { Toaster } from '@/components/ui/sonner'
import { openedRemoteAtom } from '@/state/vaults'
import { render, screen, waitFor } from '@/test/render'

import { activityFeedRetryAtom } from '../activity-feed'
import { useActivityFeedSync } from '../use-activity-feed-sync'

const feed = vi.hoisted(() => vi.fn())
vi.mock('@/lib/trpc', () => ({ trpc: { history: { feed: { query: feed } } } }))

function Feed() {
  useActivityFeedSync()
  return <Toaster />
}

test('an activity feed that can be read again closes its error', async () => {
  feed.mockRejectedValueOnce(new Error('The log is locked.')).mockResolvedValue([])
  const store = createStore()
  store.set(openedRemoteAtom, 'syv/garden')
  render(
    <Provider store={store}>
      <Feed />
    </Provider>,
  )
  expect(await screen.findByText('The log is locked.')).toBeInTheDocument()

  act(() => store.set(activityFeedRetryAtom, (n) => n + 1))

  await waitFor(() => expect(screen.queryByText('The log is locked.')).toBeNull())
})
