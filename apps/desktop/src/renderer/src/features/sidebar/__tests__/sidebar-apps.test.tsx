import { atom, Provider, createStore } from 'jotai'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { Task } from '@holi/shared'
import { DEFAULT_STATUSES, emptyVaultSnapshot, VAULT_SETTING_DEFAULTS } from '@holi/shared'
import { AppWindowIcon } from 'lucide-react'
import { act, fireEvent, render, screen } from '@/test/render'
import { nowAtom } from '@/state/clock'
import { recordStatusesReadAtom } from '@/state/planning'
import { vaultSettingsAtom } from '@/state/settings'
import { appsDestinationVisibleAtom, boardDestinationVisibleAtom } from '@/state/navigation-rail'
import { coreContributionAtom, installedPluginsAtom } from '@/state/plugins'
import {
  activeRemoteAtom,
  activeRemoteRevisionValueAtom,
  openedRemoteAtom,
  snapshotAtom,
} from '@/state/vaults'
import { SidebarProvider } from '@/components/ui/sidebar'
import { APPS_KEY, BOARD_KEY, parseTabKey } from '@/state/tab-descriptor'
import { openTabAtom, shellWorkspaceAtom } from '@/state/shell-tabs'
import { openInSplit, openTab } from '@/state/shell-workspace'
import { SidebarApps } from '../sidebar-apps'
import { TAB_MIME } from '@/features/shell/use-tab-drag'

function transfer(): DataTransfer {
  const data = new Map<string, string>()
  return {
    setData: (type: string, value: string) => void data.set(type, value),
    getData: (type: string) => data.get(type) ?? '',
    effectAllowed: 'all',
  } as unknown as DataTransfer
}

const task = (path: string, due?: string, status = 'todo') =>
  ({ path, title: path, due, status }) as Task

function setup(tasks: Task[] = [], defaultOpen = true) {
  const store = createStore()
  store.set(boardDestinationVisibleAtom, true)
  store.set(appsDestinationVisibleAtom, true)
  store.set(activeRemoteAtom, 'owner/vault')
  store.set(installedPluginsAtom, [
    { info: { id: 'tasks', label: 'Tasks', default: true } },
    {
      info: { id: 'nav-test', label: 'Navigation test', default: true },
      sidebarApps: [
        {
          id: 'mail',
          label: 'Mail',
          icon: AppWindowIcon,
          order: 10,
          render: () => null,
          unreadAtom: atom<number | null>(4),
        },
        { id: 'calendar', label: 'Calendar', icon: AppWindowIcon, order: 20, render: () => null },
        { id: 'meetings', label: 'Meetings', icon: AppWindowIcon, order: 30, render: () => null },
      ],
    },
  ])
  store.set(vaultSettingsAtom, {
    remote: 'owner/vault',
    settings: { ...VAULT_SETTING_DEFAULTS, warnings: [] },
  })
  store.set(coreContributionAtom, {
    surfaces: [{ kind: 'app', label: 'Apps', icon: AppWindowIcon, render: () => null }],
    rail: [],
    claims: [],
  })
  store.set(openedRemoteAtom, 'owner/vault')
  store.set(recordStatusesReadAtom, {
    remote: 'owner/vault',
    revision: store.get(activeRemoteRevisionValueAtom),
    stamp: null,
    retry: 0,
    file: { state: 'ready', value: [...DEFAULT_STATUSES], warnings: [] },
  })
  store.set(nowAtom, '2026-11-12T10:30')
  store.set(snapshotAtom, {
    ...emptyVaultSnapshot(),
    claimed: { tasks: { items: tasks, broken: [] } },
  })
  const onOpen = vi.fn()
  const onOpenApp = vi.fn()
  const sidebar = (activeId: string | null = null) => (
    <Provider store={store}>
      <SidebarProvider defaultOpen={defaultOpen}>
        <SidebarApps activeId={activeId} activeApp={null} onOpen={onOpen} onOpenApp={onOpenApp} />
      </SidebarProvider>
    </Provider>
  )
  return { store, onOpen, onOpenApp, sidebar }
}

test('apps navigation keeps Board before Apps and routes active tabs accessibly', async () => {
  const { sidebar, onOpen, onOpenApp } = setup([
    task('projects/task.late.md', '2026-11-11'),
    task('projects/task.today.md', '2026-11-12'),
  ])
  const user = userEvent.setup()
  render(sidebar(BOARD_KEY))

  const buttons = screen.getAllByRole('button')
  expect(buttons.every((button) => button.getAttribute('data-size') === 'rail')).toBe(true)
  expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual([
    'Mail, 4 unread threads',
    'Calendar',
    'Board, 1 overdue, 1 due today, 2 open tasks',
    'Apps',
    'Meetings',
  ])
  const board = screen.getByRole('button', {
    name: 'Board, 1 overdue, 1 due today, 2 open tasks',
  })
  expect(board).toHaveAttribute('aria-current', 'page')
  expect(
    screen.getByText('2', { selector: '[data-slot="sidebar-menu-badge"]' }),
  ).toBeInTheDocument()
  expect(
    screen.getByText('4', { selector: '[data-slot="sidebar-menu-badge"]' }),
  ).toBeInTheDocument()
  expect(board).toHaveAttribute('data-size', 'rail')
  const boardDrag = transfer()
  fireEvent.dragStart(board, { dataTransfer: boardDrag })
  expect(boardDrag.getData(TAB_MIME)).toBe('')
  fireEvent.dragEnd(board)
  expect(screen.getByRole('button', { name: 'Mail, 4 unread threads' })).toHaveAttribute(
    'data-size',
    'rail',
  )
  await user.hover(screen.getByRole('button', { name: 'Mail, 4 unread threads' }))
  expect(await screen.findByRole('tooltip')).toHaveTextContent('Mail, 4 unread threads')
  await user.click(screen.getByRole('button', { name: 'Mail, 4 unread threads' }))
  expect(onOpenApp).toHaveBeenCalledWith('mail')
  await user.click(screen.getByRole('button', { name: 'Apps' }))
  expect(onOpen).toHaveBeenCalledWith(APPS_KEY)
})

test('the collapsed Board badge remains numeric with full accessible context', () => {
  const { sidebar } = setup(
    [task('projects/task.late.md', '2026-11-11'), task('projects/task.today.md', '2026-11-12')],
    false,
  )
  render(sidebar())
  expect(
    screen.getByRole('button', { name: 'Board, 1 overdue, 1 due today, 2 open tasks' }),
  ).toBeInTheDocument()
  expect(
    screen.getByText('2', { selector: '[data-slot="sidebar-menu-badge"]' }),
  ).toBeInTheDocument()
  expect(screen.queryByText('2 due')).not.toBeInTheDocument()
})

test('open tasks without due attention stay in the accessible name without a badge', () => {
  const { sidebar } = setup([task('projects/task.open.md')])
  render(sidebar())
  expect(screen.getByRole('button', { name: 'Board, 1 open tasks' })).toBeInTheDocument()
  expect(screen.queryByText('1', { selector: '[data-slot="sidebar-menu-badge"]' })).toBeNull()
})

test('Board and Apps can be hidden and restored independently without losing navigation', async () => {
  const { store, sidebar, onOpen } = setup()
  const user = userEvent.setup()
  render(sidebar(BOARD_KEY))
  act(() => store.set(boardDestinationVisibleAtom, false))
  expect(screen.queryByRole('button', { name: 'Board' })).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Apps' }))
  expect(onOpen).toHaveBeenLastCalledWith(APPS_KEY)
  act(() => store.set(appsDestinationVisibleAtom, false))
  expect(screen.queryByRole('button', { name: 'Apps' })).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Mail, 4 unread threads' })).toBeInTheDocument()
  act(() => store.set(boardDestinationVisibleAtom, true))
  const board = screen.getByRole('button', { name: 'Board' })
  expect(board).toHaveAttribute('aria-current', 'page')
  expect(screen.queryByRole('button', { name: 'Apps' })).not.toBeInTheDocument()
  await user.click(board)
  expect(onOpen).toHaveBeenLastCalledWith(BOARD_KEY)
  act(() => store.set(appsDestinationVisibleAtom, true))
  expect(screen.getByRole('button', { name: 'Apps' })).toBeInTheDocument()
})

test('disabled destinations are omitted', () => {
  const { store, sidebar } = setup([task('projects/task.today.md', '2026-11-12')])
  store.set(vaultSettingsAtom, {
    remote: 'owner/vault',
    settings: {
      ...VAULT_SETTING_DEFAULTS,
      warnings: [],
      plugins: { ...VAULT_SETTING_DEFAULTS.plugins, vault: { tasks: false } },
    },
  })
  render(sidebar(null))
  expect(screen.queryByRole('button', { name: /Board/ })).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Apps' })).toBeInTheDocument()
  expect(
    screen.getByText('4', { selector: '[data-slot="sidebar-menu-badge"]' }),
  ).toBeInTheDocument()
  expect(
    screen.queryByText('1', { selector: '[data-slot="sidebar-menu-badge"]' }),
  ).not.toBeInTheDocument()
})

test('footer destination visits never add strip entries or reshape the saved split', async () => {
  const { store, sidebar, onOpen, onOpenApp } = setup()
  store.set(shellWorkspaceAtom, (ws) => openInSplit(openTab(ws, 'plan.md'), 'draft.md'))
  const before = store.get(shellWorkspaceAtom)
  onOpen.mockImplementation((key: string) => store.set(openTabAtom, parseTabKey(key)!))
  onOpenApp.mockImplementation((id: string) => store.set(openTabAtom, { kind: 'app', id }))
  render(sidebar())
  const user = userEvent.setup()
  for (const label of [/^Mail,/, /^Calendar$/, /^Board$/, /^Apps$/, /^Meetings$/]) {
    await user.click(screen.getByRole('button', { name: label }))
    const workspace = store.get(shellWorkspaceAtom)
    expect(workspace.destination).not.toBeNull()
    expect(workspace.entries).toEqual(before.entries)
    expect(workspace.active).toBe(before.active)
    expect(workspace.closed).toEqual(before.closed)
  }
})
