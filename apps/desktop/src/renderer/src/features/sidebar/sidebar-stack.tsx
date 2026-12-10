import { useAtomValue } from 'jotai'
import { useEffect, useState, type ReactNode } from 'react'
import { cn } from '@/lib/cn'
import { railOrderAtom } from '@/state/navigation-rail'
import { arrangeRail } from './rail-order'
import { SidebarHost } from './sidebar-hosts'
import { slideFrom } from './sidebar-front'

/** A sidebar the shell draws itself (the files, the vault apps). */
export interface CoreSidebar {
  header: ReactNode
  body: ReactNode
}

/**
 * Every sidebar the shell has, stacked in one place: a header row over a
 * body, with one rule under the header. Only `front` shows. When it changes,
 * the next comes in from the side of the rail it was picked on as the last
 * leaves the other way; the rule and the edge stay still.
 *
 * `core` sidebars are drawn here; any other id is an app's, which draws into
 * its places through `SidebarPortal`. Every one stays mounted, hidden, so
 * an app's list keeps its scroll and state while another is in front.
 */
export function SidebarStack({
  front,
  core,
  apps,
}: {
  front: string
  core: Readonly<Record<string, CoreSidebar>>
  /** The apps that draw their own sidebar, by id. */
  apps: readonly string[]
}) {
  const saved = useAtomValue(railOrderAtom)
  const ids = [...Object.keys(core), ...apps]
  const [shown, setShown] = useState({
    front,
    leaving: null as string | null,
    from: 'below' as 'above' | 'below',
  })
  if (shown.front !== front) {
    const order = arrangeRail(['front-page', 'board', 'apps', ...apps], saved)
    setShown({ front, leaving: shown.front, from: slideFrom(shown.front, front, order) })
  }
  const moved = shown.leaving !== null
  // The leaving sidebar goes when its motion ends; a hidden window runs no
  // motion, so it also goes once the motion would have.
  useEffect(() => {
    if (shown.leaving === null) return
    const timer = window.setTimeout(() => setShown((s) => ({ ...s, leaving: null })), LEAVE_MS)
    return () => window.clearTimeout(timer)
  }, [shown.leaving])

  function layer(id: string) {
    const isFront = id === front
    const isLeaving = id === shown.leaving && !isFront
    return {
      hidden: !isFront && !isLeaving,
      inert: !isFront,
      className: cn(
        'absolute inset-0',
        isFront &&
          moved &&
          (shown.from === 'below' ? 'motion-in-from-below' : 'motion-in-from-above'),
        isLeaving && (shown.from === 'below' ? 'motion-out-to-above' : 'motion-out-to-below'),
      ),
    }
  }

  return (
    <>
      <div className="relative h-14 shrink-0 overflow-hidden border-b">
        {ids.map((id) => {
          const { className, ...rest } = layer(id)
          return (
            <div key={id} {...rest} className={cn(className, 'flex items-center px-2')}>
              {core[id] ? (
                <div className="min-w-0 flex-1">{core[id].header}</div>
              ) : (
                <SidebarHost id={id} slot="header" className="min-w-0 flex-1" />
              )}
            </div>
          )
        })}
      </div>
      <div className="relative min-h-0 flex-1 overflow-hidden">
        {ids.map((id) => {
          const { className, ...rest } = layer(id)
          return (
            <div
              key={id}
              {...rest}
              className={cn(className, 'flex flex-col')}
              onAnimationEnd={(event) => {
                if (event.target === event.currentTarget && id === shown.leaving) {
                  setShown((s) => ({ ...s, leaving: null }))
                }
              }}
            >
              {core[id] ? (
                core[id].body
              ) : (
                <SidebarHost id={id} slot="body" className="flex min-h-0 flex-1 flex-col" />
              )}
            </div>
          )
        })}
      </div>
    </>
  )
}

/** Past `--motion-leave`, so the fallback never cuts the motion short. */
const LEAVE_MS = 400
