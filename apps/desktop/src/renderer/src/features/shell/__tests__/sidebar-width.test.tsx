import { Provider, createStore } from 'jotai'
import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { VAULT_SETTING_DEFAULTS } from '@holi/shared'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable'
import { render } from '@/test/render'
import { activeRemoteAtom } from '@/state/vaults'
import { vaultSettingsAtom } from '@/state/settings'
import { TitleBar } from '../title-bar'
import { useSidebarFold } from '../use-sidebar-fold'

let groupWidth = 1000
const observers = new Set<LayoutObserver>()

function targetWidth(target: Element) {
  if (target.matches('[data-group]')) return groupWidth
  if (target.matches('[data-panel]')) {
    const group = target.parentElement
    const panels = [...(group?.querySelectorAll<HTMLElement>(':scope > [data-panel]') ?? [])]
    const total = panels.reduce((sum, panel) => sum + Number(panel.style.flexGrow), 0)
    return total ? (groupWidth * Number((target as HTMLElement).style.flexGrow)) / total : 0
  }
  if (target.matches('[data-resize-handle]')) return 1
  return 0
}

class LayoutObserver implements ResizeObserver {
  private targets = new Set<Element>()

  constructor(private readonly callback: ResizeObserverCallback) {
    observers.add(this)
  }

  observe(target: Element) {
    this.targets.add(target)
  }

  unobserve(target: Element) {
    this.targets.delete(target)
  }

  disconnect() {
    this.targets.clear()
    observers.delete(this)
  }

  deliver() {
    this.callback(
      [...this.targets].map(
        (target) =>
          ({
            target,
            borderBoxSize: [{ inlineSize: targetWidth(target), blockSize: 1 }],
          }) as ResizeObserverEntry,
      ),
      this,
    )
  }
}

const originalResizeObserver = globalThis.ResizeObserver
const originalOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')

/** jsdom has no layout engine; provide the panel-group geometry the installed
 * resizable primitives observe, with a separate border-box size per target. */
function installLayoutAdapter() {
  globalThis.ResizeObserver = LayoutObserver
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get() {
      return targetWidth(this)
    },
  })
}

function deliverLayout() {
  act(() => observers.forEach((observer) => observer.deliver()))
}

function SidebarWidthHarness({ app = null }: { app?: string | null }) {
  const fold = useSidebarFold(app)
  return (
    <>
      <TitleBar
        sidebarOpen={fold.sidebarOpen}
        sidebarWidth={fold.sidebarWidth}
        leadRef={fold.leadRef}
        onToggleSidebar={fold.toggleSidebar}
      >
        <span>Workspace</span>
      </TitleBar>
      <ResizablePanelGroup orientation="horizontal" onLayoutChanged={fold.onLayoutChanged}>
        <ResizablePanel
          panelRef={fold.sidebarPanel}
          defaultSize={fold.defaultWidth}
          minSize={208}
          maxSize={360}
          collapsible
          collapsedSize={48}
          groupResizeBehavior="preserve-pixel-size"
          onResize={fold.onPanelResize}
        >
          <div ref={fold.fadeRef}>
            <div
              ref={fold.pinRef}
              aria-label="sidebar content"
              style={
                {
                  width: 'var(--sidebar-pin)',
                  '--sidebar-pin': `${fold.sidebarWidth}px`,
                } as React.CSSProperties
              }
            >
              Sidebar content
            </div>
          </div>
        </ResizablePanel>
        <ResizableHandle />
        <ResizablePanel minSize={360}>
          <output>Main content</output>
        </ResizablePanel>
      </ResizablePanelGroup>
    </>
  )
}

function createSettingsStore() {
  const store = createStore()
  store.set(activeRemoteAtom, 'team/workspace')
  store.set(vaultSettingsAtom, {
    remote: 'team/workspace',
    settings: {
      ...VAULT_SETTING_DEFAULTS,
      warnings: [],
      foldSidebarForApps: true,
    },
  })
  return store
}

function renderHarness(app: string | null = null, store = createSettingsStore()) {
  return render(
    <Provider store={store}>
      <SidebarWidthHarness app={app} />
    </Provider>,
  )
}

function expectWidthsToAlign() {
  const panel = document.querySelector<HTMLElement>('[data-panel]')!
  const content = screen.getByLabelText('sidebar content')
  const lead = document.querySelector<HTMLElement>('[data-window-band="lights"]')!
  const allocated = panel.offsetWidth
  const pinned = Number(content.style.getPropertyValue('--sidebar-pin').replace('px', ''))
  const titleLead = Number(lead.style.getPropertyValue('--lead-width').replace('px', ''))

  expect(pinned).toBeCloseTo(allocated, 0)
  expect(titleLead).toBeCloseTo(allocated + 1, 0)
  expect(lead).toHaveAttribute('data-open')
}

afterEach(() => {
  globalThis.ResizeObserver = originalResizeObserver
  if (originalOffsetWidth) {
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', originalOffsetWidth)
  } else {
    Reflect.deleteProperty(HTMLElement.prototype, 'offsetWidth')
  }
  observers.clear()
  localStorage.removeItem('holi.sidebar.width')
  vi.restoreAllMocks()
})

describe('sidebar width consumer', () => {
  it('restores a saved width, keeps it through rerender, and toggles through the title bar', async () => {
    installLayoutAdapter()
    groupWidth = 1000
    localStorage.setItem('holi.sidebar.width', '280')
    const user = userEvent.setup()
    const store = createSettingsStore()
    const view = renderHarness(null, store)
    deliverLayout()

    expectWidthsToAlign()
    expect(document.querySelector<HTMLElement>('[data-panel]')!.offsetWidth).toBeCloseTo(280, 0)
    expect(screen.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible()
    view.rerender(
      <Provider store={store}>
        <SidebarWidthHarness />
      </Provider>,
    )
    deliverLayout()
    expectWidthsToAlign()
    expect(localStorage.getItem('holi.sidebar.width')).toBe('280')

    await user.click(screen.getByRole('button', { name: 'Collapse sidebar' }))
    await act(async () => new Promise((resolve) => window.setTimeout(resolve, 320)))
    await user.click(screen.getByRole('button', { name: 'Expand sidebar' }))
    await act(async () => new Promise((resolve) => window.setTimeout(resolve, 320)))

    expectWidthsToAlign()
    expect(localStorage.getItem('holi.sidebar.width')).toBe('280')
  })

  it('tracks expanded allocation after the group grows and shrinks while folded without saving system sizes', async () => {
    installLayoutAdapter()
    groupWidth = 1000
    localStorage.setItem('holi.sidebar.width', '248')
    const user = userEvent.setup()
    renderHarness()
    deliverLayout()

    await user.click(screen.getByRole('button', { name: 'Collapse sidebar' }))
    await act(async () => new Promise((resolve) => window.setTimeout(resolve, 320)))
    groupWidth = 1500
    deliverLayout()
    expect(localStorage.getItem('holi.sidebar.width')).toBe('248')
    await user.click(screen.getByRole('button', { name: 'Expand sidebar' }))
    await act(async () => new Promise((resolve) => window.setTimeout(resolve, 320)))
    expectWidthsToAlign()
    expect(screen.getByLabelText('sidebar content')).toHaveStyle({ '--sidebar-pin': '360px' })

    await user.click(screen.getByRole('button', { name: 'Collapse sidebar' }))
    await act(async () => new Promise((resolve) => window.setTimeout(resolve, 320)))
    groupWidth = 800
    deliverLayout()
    expect(localStorage.getItem('holi.sidebar.width')).toBe('248')
    await user.click(screen.getByRole('button', { name: 'Expand sidebar' }))
    await act(async () => new Promise((resolve) => window.setTimeout(resolve, 320)))
    expectWidthsToAlign()
    expect(localStorage.getItem('holi.sidebar.width')).toBe('248')
  })

  it('folds for app entry and restores the expanded sidebar on exit without a personal vault', async () => {
    installLayoutAdapter()
    groupWidth = 1000
    const store = createSettingsStore()
    localStorage.removeItem('holi.sidebar.width')
    const view = renderHarness(null, store)
    deliverLayout()
    expect(screen.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible()

    view.rerender(
      <Provider store={store}>
        <SidebarWidthHarness app="mail" />
      </Provider>,
    )
    await act(async () => new Promise((resolve) => window.setTimeout(resolve, 320)))
    expect(screen.getByRole('button', { name: 'Expand sidebar' })).toBeVisible()
    expect(localStorage.getItem('holi.sidebar.width')).toBeNull()

    view.rerender(
      <Provider store={store}>
        <SidebarWidthHarness />
      </Provider>,
    )
    await act(async () => new Promise((resolve) => window.setTimeout(resolve, 320)))
    expect(screen.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible()
    expectWidthsToAlign()
    expect(localStorage.getItem('holi.sidebar.width')).toBeNull()
  })

  it('settles rapid double toggles at the final expanded allocation', async () => {
    installLayoutAdapter()
    groupWidth = 1000
    localStorage.setItem('holi.sidebar.width', '248')
    const user = userEvent.setup()
    renderHarness()
    deliverLayout()

    const toggle = screen.getByRole('button', { name: 'Collapse sidebar' })
    await user.click(toggle)
    await user.click(toggle)
    await act(async () => new Promise((resolve) => window.setTimeout(resolve, 320)))

    expect(screen.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible()
    expectWidthsToAlign()
    expect(localStorage.getItem('holi.sidebar.width')).toBe('248')
  })
})
