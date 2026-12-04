import { useLayoutEffect, useRef } from 'react'

/** Fixed-height rows let refreshes retain the reader's exact place without animation. */
export function useMailListViewport(
  visible: boolean,
  rowIds: readonly string[],
  scope: string,
  reportVisibleRowCount: (count: number | null) => void,
) {
  const viewportRef = useRef<HTMLDivElement>(null)
  const rowRef = useRef<HTMLDivElement>(null)
  const measuredHeight = useRef(0)
  const prior = useRef<{
    ids: readonly string[]
    scope: string
    top: number
    height: number
  } | null>(null)

  // Reattach when the representative skeleton is replaced by a real row.
  useLayoutEffect(() => {
    const viewport = viewportRef.current?.querySelector<HTMLElement>(
      '[data-slot="scroll-area-viewport"]',
    )
    if (!viewport) return
    const report = () => {
      const measured = rowRef.current?.getBoundingClientRect().height ?? 0
      if (measured > 0) measuredHeight.current = measured
      const height = measuredHeight.current
      reportVisibleRowCount(
        visible && viewport.clientHeight > 0 && height > 0
          ? Math.min(500, Math.max(1, Math.ceil(viewport.clientHeight / height)))
          : null,
      )
    }
    const onScroll = () => {
      if (prior.current) prior.current.top = viewport.scrollTop
    }
    const observer = new ResizeObserver(report)
    observer.observe(viewport)
    if (rowRef.current) observer.observe(rowRef.current)
    viewport.addEventListener('scroll', onScroll, { passive: true })
    report()
    return () => {
      observer.disconnect()
      viewport.removeEventListener('scroll', onScroll)
    }
  })

  useLayoutEffect(() => {
    const viewport = viewportRef.current?.querySelector<HTMLElement>(
      '[data-slot="scroll-area-viewport"]',
    )
    if (!viewport) return
    const previous = prior.current
    const height = rowRef.current?.getBoundingClientRect().height ?? previous?.height ?? 0
    if (visible && previous && previous.scope === scope && previous.height > 0 && height > 0) {
      const first = Math.floor(previous.top / previous.height)
      const anchor = previous.ids.slice(first).find((id) => rowIds.includes(id))
      if (previous.top === 0) viewport.scrollTop = 0
      else if (anchor) {
        const offset = previous.top - previous.ids.indexOf(anchor) * previous.height
        viewport.scrollTop = Math.max(0, rowIds.indexOf(anchor) * height + offset)
      }
    } else if (previous?.scope !== scope) viewport.scrollTop = 0
    prior.current = { ids: [...rowIds], scope, top: viewport.scrollTop, height }
  }, [rowIds, scope, visible])

  return { viewportRef, rowRef }
}
