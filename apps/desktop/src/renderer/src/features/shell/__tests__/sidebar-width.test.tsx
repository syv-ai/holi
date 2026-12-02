import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable'
import { useSidebarFold } from '../use-sidebar-fold'
import { render } from '@/test/render'

let groupWidth = 1000
const observers = new Set<LayoutObserver>()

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
            borderBoxSize: [{ inlineSize: groupWidth, blockSize: 1 }],
          }) as ResizeObserverEntry,
      ),
      this,
    )
  }
}

const originalResizeObserver = globalThis.ResizeObserver
const originalOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')

function installLayoutAdapter() {
  globalThis.ResizeObserver = LayoutObserver
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get() {
      if (this.matches('[data-group]')) return groupWidth
      if (this.matches('[data-panel]')) {
        const group = this.parentElement
        const panels = [...(group?.querySelectorAll<HTMLElement>(':scope > [data-panel]') ?? [])]
        const total = panels.reduce((sum, panel) => sum + Number(panel.style.flexGrow), 0)
        return total ? (groupWidth * Number(this.style.flexGrow)) / total : 0
      }
      return 0
    },
  })
}

function deliverLayout() {
  act(() => observers.forEach((observer) => observer.deliver()))
}

function SidebarWidthHarness() {
  const fold = useSidebarFold(null)
  return (
    <>
      <button onClick={fold.toggleSidebar}>
        {fold.sidebarOpen ? 'Collapse sidebar' : 'Expand sidebar'}
      </button>
      <div
        ref={fold.leadRef}
        data-window-band="lights"
        style={{ '--lead-width': `${fold.sidebarWidth + 1}px` } as React.CSSProperties}
      />
      <ResizablePanelGroup orientation="horizontal" onLayoutChanged={() => {}}>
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

afterEach(() => {
  globalThis.ResizeObserver = originalResizeObserver
  if (originalOffsetWidth) {
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', originalOffsetWidth)
  } else {
    Reflect.deleteProperty(HTMLElement.prototype, 'offsetWidth')
  }
  observers.clear()
  vi.restoreAllMocks()
})

describe('sidebar width consumer', () => {
  it('tracks the final expanded panel width after the group grows while folded', async () => {
    installLayoutAdapter()
    groupWidth = 1000
    localStorage.setItem('holi.sidebar.width', '248')
    const user = userEvent.setup()
    render(<SidebarWidthHarness />)
    deliverLayout()

    const content = screen.getByLabelText('sidebar content')
    const band = document.querySelector('[data-window-band="lights"]')
    expect(content).toHaveStyle({ '--sidebar-pin': '248px' })
    expect(band).toHaveStyle({ '--lead-width': '249px' })

    await user.click(screen.getByRole('button', { name: 'Collapse sidebar' }))
    await act(async () => new Promise((resolve) => window.setTimeout(resolve, 320)))
    expect(content).toHaveStyle({ '--sidebar-pin': '248px' })

    groupWidth = 1500
    deliverLayout()
    await user.click(screen.getByRole('button', { name: 'Expand sidebar' }))
    await act(async () => new Promise((resolve) => window.setTimeout(resolve, 320)))

    expect(content).toHaveStyle({ '--sidebar-pin': '360px' })
    expect(band).toHaveStyle({ '--lead-width': '361px' })
  })
})
