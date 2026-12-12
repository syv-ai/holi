import { type CSSProperties, type ReactNode, type Ref } from 'react'
import { atom, useAtomValue } from 'jotai'
import { installedPluginsAtom } from '@/state/plugins'
import { IconButton } from '@/composites/icon-button'
import { PanelLeftIcon } from 'lucide-react'

import { ActivityButton } from '../activity/activity-button'

const hiddenTitleBarItem = atom(false)

export function leadWidth(sidebarWidth: number) {
  return sidebarWidth + 1
}

export function TitleBar({
  sidebarOpen,
  sidebarWidth,
  leadRef,
  onToggleSidebar,
  children,
}: {
  sidebarOpen: boolean
  sidebarWidth: number
  leadRef: Ref<HTMLDivElement>
  onToggleSidebar: () => void
  children: ReactNode
}) {
  const titleBarItem = useAtomValue(installedPluginsAtom).find(
    (plugin) => plugin.titleBarItem,
  )?.titleBarItem
  const itemVisible = useAtomValue(titleBarItem?.visible ?? hiddenTitleBarItem)
  const TitleBarItem = itemVisible ? titleBarItem?.Component : undefined
  return (
    <header
      data-slot="app-chrome"
      className="app-drag bg-sidebar flex h-11 shrink-0 items-center border-b"
    >
      <div
        ref={leadRef}
        data-window-band="lights"
        data-open={sidebarOpen || undefined}
        style={
          sidebarOpen
            ? ({ '--lead-width': `${leadWidth(sidebarWidth)}px` } as CSSProperties)
            : undefined
        }
        className="group/lead data-open:border-e data-open:w-(--lead-width) flex h-full shrink-0 items-center gap-1 overflow-hidden px-2"
      >
        {}
        {TitleBarItem ? <TitleBarItem /> : null}
        {}
        <div className="hidden flex-1 group-data-open/lead:block" />
        {}
        <div className="hidden group-data-open/lead:flex">
          <ActivityButton />
        </div>
        <IconButton
          label={sidebarOpen ? 'Collapse sidebar' : 'Expand sidebar'}
          onClick={onToggleSidebar}
        >
          <PanelLeftIcon aria-hidden="true" />
        </IconButton>
      </div>
      {children}
    </header>
  )
}
