import { render, screen, waitFor, within } from '@/test/render'
import userEvent from '@testing-library/user-event'
import { Provider, createStore } from 'jotai'
import { beforeEach, expect, test, vi } from 'vitest'
import { emptyVaultSnapshot } from '@holi/shared'
import { activeRemoteAtom } from '@/plugin-api'
import { SidebarHostsProvider } from '../sidebar-hosts'
import { SidebarStack } from '../sidebar-stack'

// eslint-disable-next-line no-restricted-imports -- Stub the real plugin's capture, as its own tests do.
import { startCapture } from '../../../../../plugins/transcribe/renderer/audio/capture'
// eslint-disable-next-line no-restricted-imports -- Exercise the real Meetings view at the sidebar seam.
import { MeetingsSurface } from '../../../../../plugins/transcribe/renderer/meetings-surface'
// eslint-disable-next-line no-restricted-imports -- Read the real recorder's phase.
import { recorderAtom } from '../../../../../plugins/transcribe/renderer/recorder'
// eslint-disable-next-line no-restricted-imports -- Seed the plugin's own atoms.
import {
  MEETINGS_APP,
  meetingsAtom,
  profilesAtom,
  shownMeetingIdAtom,
} from '../../../../../plugins/transcribe/renderer/state'
// eslint-disable-next-line no-restricted-imports -- Share the plugin's meeting fixture.
import { meeting, profile } from '../../../../../plugins/transcribe/test/meeting-fixture'

const run = vi.hoisted(() => vi.fn())
vi.mock('@/lib/trpc', () => ({
  trpc: {
    cap: { run: { mutate: (input: unknown) => run(input) } },
    vaults: { open: { mutate: async () => emptyVaultSnapshot() } },
  },
}))
vi.mock('../../../../../plugins/transcribe/renderer/audio/capture', () => ({
  startCapture: vi.fn(),
}))

const calls = (name: string): unknown[] =>
  run.mock.calls
    .map(([c]) => c as { name: string; paramsJson?: string })
    .filter((c) => c.name === name)
    .map((c) => (c.paramsJson === undefined ? undefined : JSON.parse(c.paramsJson)))

beforeEach(() => {
  run.mockReset()
  run.mockImplementation(async ({ name }: { name: string }) => {
    if (name === 'meeting.start') return { meetingId: 'm9' }
    if (name === 'meeting.key.status')
      return {
        set: true,
        source: 'app',
        service: { url: null, model: null },
        ready: true,
        elsewhere: false,
      }
    if (name === 'meeting.get') return { ...meeting, id: 'm9', segments: [], cards: [], chunks: [] }
    return { ok: true }
  })
  vi.mocked(startCapture).mockReset()
  vi.mocked(startCapture).mockImplementation(async (o) => ({
    stop: async () => {},
    sources: { microphone: o.microphone, system: o.system },
    problems: [],
  }))
})

function storeFor() {
  const store = createStore()
  store.set(activeRemoteAtom, 'syv/vault')
  store.set(profilesAtom, [profile])
  store.set(meetingsAtom, [])
  return store
}

function Shell({
  store,
  open,
  id,
  front = MEETINGS_APP,
}: {
  store: ReturnType<typeof createStore>
  open: boolean
  id?: string
  front?: string
}) {
  return (
    <Provider store={store}>
      <SidebarHostsProvider hosted shown={open} front={front}>
        <nav aria-label="Sidebar">
          <SidebarStack front={front} apps={[MEETINGS_APP]} core={{}} />
        </nav>
        <main aria-label="View">
          <MeetingsSurface {...(id === undefined ? {} : { id })} />
        </main>
      </SidebarHostsProvider>
    </Provider>
  )
}

test('the sidebar holds the setup and the one Record, which uses the title typed there', async () => {
  const store = storeFor()
  render(<Shell store={store} open />)
  const sidebar = screen.getByRole('navigation', { name: 'Sidebar' })
  const view = screen.getByRole('main', { name: 'View' })

  expect(await within(sidebar).findByLabelText('Meeting title')).toBeInTheDocument()
  expect(within(sidebar).getByRole('combobox', { name: 'Profile' })).toBeInTheDocument()
  expect(screen.getAllByRole('button', { name: 'Record' })).toHaveLength(1)
  expect(within(view).queryByRole('button', { name: 'Record' })).toBeNull()
  expect(within(view).queryByLabelText('Meeting title')).toBeNull()

  await userEvent.type(within(sidebar).getByLabelText('Meeting title'), 'Planning')
  await userEvent.click(within(sidebar).getByRole('button', { name: 'Record' }))
  await waitFor(() => expect(store.get(recorderAtom).phase).toBe('recording'))
  expect(calls('meeting.start')).toEqual([{ profileId: 'planning', title: 'Planning' }])
}, 15_000)

test('recording controls remain reachable when another app comes to the sidebar front', async () => {
  const store = storeFor()
  const { rerender } = render(<Shell store={store} open />)
  const sidebar = screen.getByRole('navigation', { name: 'Sidebar' })
  await userEvent.click(await within(sidebar).findByRole('button', { name: 'Record' }))
  await within(sidebar).findByRole('button', { name: 'Stop' })

  rerender(<Shell store={store} open front="files" />)

  const view = screen.getByRole('main', { name: 'View' })
  const stop = await within(view).findByRole('button', { name: 'Stop' })
  expect(within(view).getByRole('heading', { name: 'Planning call' })).toBeInTheDocument()
  expect(within(view).getByRole('combobox', { name: 'Profile' })).toBeInTheDocument()
  await userEvent.click(stop)
  expect(await within(view).findByRole('button', { name: 'Record' })).toBeInTheDocument()
})

test('a folded sidebar gives the view its setup and Record back', async () => {
  const store = storeFor()
  render(<Shell store={store} open={false} />)
  const view = screen.getByRole('main', { name: 'View' })
  expect(await within(view).findByLabelText('Meeting title')).toBeInTheDocument()
  expect(within(view).getByRole('button', { name: 'Record' })).toBeInTheDocument()
}, 15_000)

test('a list kept in the view keeps its way back to it', async () => {
  const store = storeFor()
  store.set(meetingsAtom, [
    {
      id: meeting.id,
      title: meeting.title,
      startedAt: meeting.startedAt,
      phase: 'done',
      cards: 0,
      folder: 'Meetings/2026-12-10 Planning.meeting',
    },
  ])
  store.set(shownMeetingIdAtom, meeting.id)

  render(<Shell store={store} open id="" />)
  const view = screen.getByRole('main', { name: 'View' })
  await userEvent.click(await within(view).findByRole('button', { name: 'All meetings' }))
  expect(store.get(shownMeetingIdAtom)).toBeNull()
}, 15_000)
