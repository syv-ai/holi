import { useLayoutEffect, useRef } from 'react'

const MIN_ROWS = 1
const MAX_ROWS = 500

/** Measures the real scroll viewport and a real/skeleton row without polling. */
export function useMailListViewport(
  visible: boolean,
  rowIds: readonly string[],
  scope: string,
  reportVisibleRowCount: (count: number | null) => void,
) {
  const viewportRef = useRef<HTMLDivElement>(null)
  const rowRef = useRef<HTMLDivElement>(null)
  const prior = useRef<{ ids: readonly string[]; scope: string; top: number } | null>(null)
  const scrollVersion = useRef(0)

  useLayoutEffect(() => {
    const viewport = viewportRef.current?.querySelector<HTMLElement>(
      '[data-slot="scroll-area-viewport"]',
    )
    if (!viewport) return
    const onScroll = () => {
      scrollVersion.current += 1
    }
    viewport.addEventListener('scroll', onScroll, { passive: true })
    const measure = () => {
      if (!visible || viewport.clientHeight <= 0) return null
      const row = rowRef.current
      const height = row?.getBoundingClientRect().height ?? 0
      if (height <= 0) return null
      return Math.max(MIN_ROWS, Math.min(MAX_ROWS, Math.ceil(viewport.clientHeight / height)))
    }
    const report = () => reportVisibleRowCount(measure())
    const observer = new ResizeObserver(report)
    observer.observe(viewport)
    if (rowRef.current) observer.observe(rowRef.current)
    report()
    return () => {
      observer.disconnect()
      viewport.removeEventListener('scroll', onScroll)
    }
  }, [visible, reportVisibleRowCount])

  useLayoutEffect(() => {
    const viewport = viewportRef.current?.querySelector<HTMLElement>(
      '[data-slot="scroll-area-viewport"]',
    )
    if (!viewport) return
    const previous = prior.current
    prior.current = { ids: [...rowIds], scope, top: viewport.scrollTop }
    if (!visible || !previous || previous.scope !== scope || previous.top === 0) {
      if (previous?.scope !== scope) viewport.scrollTop = 0
      return
    }
    if (previous.ids.length === rowIds.length && previous.ids.every((id, i) => rowIds[i] === id))
      return
    const version = scrollVersion.current
    const oldIndex = Math.max(
      0,
      Math.floor(previous.top / (rowRef.current?.getBoundingClientRect().height || 1)),
    )
    const anchorId = previous.ids.slice(oldIndex).find((id) => rowIds.includes(id))
    if (!anchorId) return
    const row = viewport.querySelector<HTMLElement>(`[id="${CSS.escape(anchorId)}"]`)
    if (!row) return
    const offset = previous.top - oldIndex * (rowRef.current?.getBoundingClientRect().height || 1)
    requestAnimationFrame(() => {
      if (scrollVersion.current !== version || !viewport.isConnected) return
      const current = viewport.querySelector<HTMLElement>(`[id="${CSS.escape(anchorId)}"]`)
      if (current) viewport.scrollTop = current.offsetTop + offset
    })
  }, [rowIds, scope, visible])

  return { viewportRef, rowRef }
}
