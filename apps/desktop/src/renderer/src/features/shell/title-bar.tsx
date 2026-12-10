import { type CSSProperties, type ReactNode, type Ref } from 'react'
import { atom, useAtomValue } from 'jotai'
import { installedPluginsAtom } from '@/state/plugins'
import { IconButton } from '@/composites/icon-button'
import { PanelLeftIcon } from 'lucide-react'

import { ActivityButton } from '../activity/activity-button'

const hiddenTitleBarItem = atom(false)

/**
 * The window's one top band, after MonoCode and Superset: the traffic lights,
 * the sidebar's own controls over the sidebar, and the view's header (the
 * tabs) beside them, on the sidebar's ground: that ground, not a rule, parts
 * it from the view below. Its height (`h-11`, 44px) is the one main centres
 * the lights on (`TITLE_BAND_HEIGHT` in `src/main/index.ts`): change the two
 * together. Open, the lead matches
 * the sidebar's width, so its divider runs on from the resize handle below;
 * collapsed, it shrinks to the lights and the toggle.
 */
/**
 * The lead's width for a sidebar this wide. The resize handle is a 1px line
 * after the panel, and the lead's divider is its own last pixel, so the lead
 * runs a pixel past the sidebar to put the two in one line.
 */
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
  /** Resized by the shell as the sidebar moves, without a render. */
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
        {/* No mark of Holi's here: on macOS the traffic lights hold this
            corner, elsewhere the system's own frame names the app above it,
            and the New tab carries the wordmark. */}
        {TitleBarItem ? <TitleBarItem /> : null}
        {/* Open, the toggle rides the divider (and so follows a resize);
            collapsed, it sits by the traffic lights. Off the attribute the
            shell flips mid-toggle, so it moves with the motion. */}
        <div className="hidden flex-1 group-data-open/lead:block" />
        {/* Who changed what lately: beside the toggle while the sidebar is
            open, gone with it in the rail. */}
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
