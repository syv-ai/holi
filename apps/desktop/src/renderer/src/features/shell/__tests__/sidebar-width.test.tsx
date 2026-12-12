import { Provider, createStore } from 'jotai'
import { act, fireEvent, screen } from '@testing-library/react'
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
    return total
      ? Math.round(((groupWidth - 1) * Number((target as HTMLElement).style.flexGrow)) / total)
      : 0
  }
  if (target.matches('[data-slot="resizable-handle"]')) return 1
  return 0
}

function targetLeft(target: Element) {
  let left = 0
  for (const sibling of target.parentElement?.children ?? []) {
    if (sibling === target) break
    left += targetWidth(sibling)
  }
  return left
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
      [...this.targets].map((target) => {
        const contentRect = target.getBoundingClientRect()
        const size = [{ inlineSize: targetWidth(target), blockSize: contentRect.height }]
        return {
          target,
          contentRect,
          borderBoxSize: size,
          contentBoxSize: size,
          devicePixelContentBoxSize: size,
        }
      }),
      this,
    )
  }
}

const originalBoundingRect = Element.prototype.getBoundingClientRect
const originalResizeObserver = globalThis.ResizeObserver
const originalOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')
const originalOffsetLeft = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetLeft')

function installLayoutAdapter() {
  globalThis.ResizeObserver = LayoutObserver
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.matches('[data-group]')) return new DOMRect(0, 100, groupWidth, 100)
    if (this.matches('[data-panel], [data-slot="resizable-handle"]')) {
      return new DOMRect(targetLeft(this), 100, targetWidth(this), 100)
    }
    return originalBoundingRect.call(this)
  })
  Object.defineProperty(HTMLElement.prototype, 'offsetLeft', {
    configurable: true,
    get() {
      return targetLeft(this)
    },
  })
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

function SidebarWidthHarness({
  app = null,
  railWidth = 0,
}: {
  app?: string | null

  railWidth?: number
}) {
  const fold = useSidebarFold(app, railWidth)
  return (
    <>
      <TitleBar
        sidebarOpen={fold.sidebarOpen}
        sidebarWidth={fold.sidebarWidth + railWidth}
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
          collapsedSize={railWidth ? 0 : 48}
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
    },
  })
  return store
}

function renderHarness(app: string | null = null, store = createSettingsStore(), railWidth = 0) {
  return render(
    <Provider store={store}>
      <SidebarWidthHarness app={app} railWidth={railWidth} />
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
  if (originalOffsetLeft) {
    Object.defineProperty(HTMLElement.prototype, 'offsetLeft', originalOffsetLeft)
  } else {
    Reflect.deleteProperty(HTMLElement.prototype, 'offsetLeft')
  }
  observers.clear()
  localStorage.removeItem('holi.sidebar.width')
  localStorage.removeItem('holi.sidebar.open')
  vi.useRealTimers()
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

    const separator = screen.getByRole('separator')
    const startX = separator.getBoundingClientRect().left
    fireEvent(
      separator,
      new MouseEvent('pointerdown', {
        bubbles: true,
        cancelable: true,
        clientX: startX,
        clientY: 150,
        button: 0,
        buttons: 1,
      }),
    )
    fireEvent(
      document,
      new MouseEvent('pointermove', {
        bubbles: true,
        clientX: startX + 50,
        clientY: 150,
        buttons: 1,
      }),
    )
    deliverLayout()
    fireEvent(
      document,
      new MouseEvent('pointerup', {
        bubbles: true,
        clientX: startX + 50,
        clientY: 150,
        button: 0,
      }),
    )
    await act(async () => new Promise((resolve) => window.setTimeout(resolve, 0)))
    const resizedWidth = localStorage.getItem('holi.sidebar.width')
    expect(resizedWidth).not.toBe('280')
    expect(resizedWidth).not.toBeNull()
    expectWidthsToAlign()
    view.unmount()

    renderHarness(null, store)
    deliverLayout()
    expectWidthsToAlign()
    expect(document.querySelector<HTMLElement>('[data-panel]')!.offsetWidth).toBeCloseTo(
      Number(resizedWidth),
      0,
    )

    await user.click(screen.getByRole('button', { name: 'Collapse sidebar' }))
    await act(async () => new Promise((resolve) => window.setTimeout(resolve, 320)))
    await user.click(screen.getByRole('button', { name: 'Expand sidebar' }))
    await act(async () => new Promise((resolve) => window.setTimeout(resolve, 320)))

    expectWidthsToAlign()
    expect(localStorage.getItem('holi.sidebar.width')).toBe(resizedWidth)
  })

  it('saves the target keyboard width before a delayed resize observation', async () => {
    installLayoutAdapter()
    groupWidth = 1000
    localStorage.setItem('holi.sidebar.width', '248')
    renderHarness()
    deliverLayout()

    const separator = screen.getByRole('separator')
    fireEvent.keyDown(separator, { key: 'ArrowRight', shiftKey: true })
    await act(async () => new Promise((resolve) => window.setTimeout(resolve, 0)))
    deliverLayout()

    expect(localStorage.getItem('holi.sidebar.width')).toBe('298')
    expectWidthsToAlign()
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
    deliverLayout()
    const panel = document.querySelector<HTMLElement>('[data-panel]')!
    const content = screen.getByLabelText('sidebar content')
    const lead = document.querySelector<HTMLElement>('[data-window-band="lights"]')!
    expect(Number(lead.style.getPropertyValue('--lead-width').replace('px', ''))).toBeCloseTo(
      panel.offsetWidth + 1,
      0,
    )
    expect(panel.offsetWidth).toBeGreaterThan(48)
    expect(content).toHaveStyle({ '--sidebar-pin': '248px' })
    await act(async () => new Promise((resolve) => window.setTimeout(resolve, 320)))
    deliverLayout()
    expectWidthsToAlign()
    expect(panel.offsetWidth).toBeCloseTo(360, 0)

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
    expect(localStorage.getItem('holi.sidebar.open')).toBeNull()
  })

  it.each([0, 48])(
    'restores collapse and width with navigation rail width %s',
    async (railWidth) => {
      installLayoutAdapter()
      groupWidth = 1000
      localStorage.setItem('holi.sidebar.width', '280')
      const view = renderHarness(null, createSettingsStore(), railWidth)
      deliverLayout()
      await userEvent.setup().click(screen.getByRole('button', { name: 'Collapse sidebar' }))
      await act(async () => new Promise((resolve) => window.setTimeout(resolve, 320)))
      expect(localStorage.getItem('holi.sidebar.open')).toBe('false')
      expect(document.querySelector<HTMLElement>('[data-panel]')!.offsetWidth).toBe(
        railWidth ? 0 : 48,
      )
      view.unmount()

      const collapsed = renderHarness(null, createSettingsStore(), railWidth)
      deliverLayout()
      expect(screen.getByRole('button', { name: 'Expand sidebar' })).toBeVisible()
      expect(document.querySelector<HTMLElement>('[data-panel]')!.offsetWidth).toBe(
        railWidth ? 0 : 48,
      )
      await userEvent.setup().click(screen.getByRole('button', { name: 'Expand sidebar' }))
      await act(async () => new Promise((resolve) => window.setTimeout(resolve, 320)))
      expect(localStorage.getItem('holi.sidebar.open')).toBe('true')
      expect(document.querySelector<HTMLElement>('[data-panel]')!.offsetWidth).toBeCloseTo(280, 0)
      collapsed.unmount()

      renderHarness(null, createSettingsStore(), railWidth)
      deliverLayout()
      expect(screen.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible()
    },
  )

  it.each([0, 48])('remembers keyboard folds with navigation rail width %s', async (railWidth) => {
    installLayoutAdapter()
    groupWidth = 1000
    localStorage.setItem('holi.sidebar.width', '280')
    const view = renderHarness(null, createSettingsStore(), railWidth)
    deliverLayout()
    fireEvent.keyDown(screen.getByRole('separator'), { key: 'Enter' })
    await act(async () => new Promise((resolve) => window.setTimeout(resolve, 0)))
    deliverLayout()
    expect(screen.getByRole('button', { name: 'Expand sidebar' })).toBeVisible()
    expect(localStorage.getItem('holi.sidebar.width')).toBe('280')
    view.unmount()

    const collapsed = renderHarness(null, createSettingsStore(), railWidth)
    deliverLayout()
    expect(screen.getByRole('button', { name: 'Expand sidebar' })).toBeVisible()
    expect(document.querySelector<HTMLElement>('[data-panel]')!.offsetWidth).toBe(
      railWidth ? 0 : 48,
    )
    fireEvent.keyDown(screen.getByRole('separator'), { key: 'Enter' })
    await act(async () => new Promise((resolve) => window.setTimeout(resolve, 0)))
    deliverLayout()
    expect(document.querySelector<HTMLElement>('[data-panel]')!.offsetWidth).toBeCloseTo(280, 0)
    collapsed.unmount()

    renderHarness(null, createSettingsStore(), railWidth)
    deliverLayout()
    expect(screen.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible()
    expect(document.querySelector<HTMLElement>('[data-panel]')!.offsetWidth).toBeCloseTo(280, 0)
  })

  it('does not save app-driven collapse over the user preference', async () => {
    installLayoutAdapter()
    groupWidth = 1000
    localStorage.setItem('holi.sidebar.open', 'true')
    const view = renderHarness(null)
    deliverLayout()
    view.rerender(
      <Provider store={createSettingsStore()}>
        <SidebarWidthHarness app="calendar" />
      </Provider>,
    )
    await act(async () => new Promise((resolve) => window.setTimeout(resolve, 320)))
    expect(screen.getByRole('button', { name: 'Expand sidebar' })).toBeVisible()
    expect(localStorage.getItem('holi.sidebar.open')).toBe('true')
    view.rerender(
      <Provider store={createSettingsStore()}>
        <SidebarWidthHarness />
      </Provider>,
    )
    await act(async () => new Promise((resolve) => window.setTimeout(resolve, 320)))
    expect(screen.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible()
    expect(localStorage.getItem('holi.sidebar.open')).toBe('true')
    expect(document.querySelector<HTMLElement>('[data-panel]')!.offsetWidth).toBeCloseTo(248, 0)
  })

  it('spans the navigation rail in the title band and folds the sidebar to nothing beside it', async () => {
    installLayoutAdapter()
    groupWidth = 1000
    localStorage.setItem('holi.sidebar.width', '248')
    renderHarness(null, createSettingsStore(), 48)
    deliverLayout()

    const panel = document.querySelector<HTMLElement>('[data-panel]')!
    const lead = document.querySelector<HTMLElement>('[data-window-band="lights"]')!
    const titleLead = () => Number(lead.style.getPropertyValue('--lead-width').replace('px', ''))
    expect(titleLead()).toBeCloseTo(panel.offsetWidth + 48 + 1, 0)

    await userEvent.setup().click(screen.getByRole('button', { name: 'Collapse sidebar' }))
    await act(async () => new Promise((resolve) => window.setTimeout(resolve, 320)))
    deliverLayout()

    expect(panel.offsetWidth).toBe(0)
    expect(lead).not.toHaveAttribute('data-open')
    expect(screen.getByRole('button', { name: 'Expand sidebar' })).toBeVisible()
  })

  it('settles rapid double toggles at the final expanded allocation', async () => {
    installLayoutAdapter()
    groupWidth = 1000
    localStorage.setItem('holi.sidebar.width', '248')
    vi.useFakeTimers()
    renderHarness()
    deliverLayout()

    const toggle = screen.getByRole('button', { name: 'Collapse sidebar' })
    fireEvent.click(toggle)
    fireEvent.click(toggle)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(320)
    })

    expect(screen.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible()
    expectWidthsToAlign()
    expect(localStorage.getItem('holi.sidebar.width')).toBe('248')
  })
})
