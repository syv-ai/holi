import { useEffect, useLayoutEffect, useRef } from 'react'
import {
  useEventCalendar,
  useEventCalendarSelector,
} from '@/components/ui/event-calendar/event-calendar'

const SWIPE_THRESHOLD = 50
const SWIPE_IDLE_MS = 180

interface SwipeState {
  travel: number
  paged: boolean
}

const SWIPE_START: SwipeState = { travel: 0, paged: false }

type SwipeWheel = Pick<WheelEvent, 'deltaX' | 'deltaY' | 'deltaMode' | 'shiftKey'>

function horizontalTravel(event: SwipeWheel): number {
  const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1
  if (event.shiftKey) return (event.deltaX || event.deltaY) * scale
  return Math.abs(event.deltaX) > 2 * Math.abs(event.deltaY) ? event.deltaX * scale : 0
}

function readSwipe(
  state: SwipeState,
  event: SwipeWheel,
): { state: SwipeState; page: -1 | 0 | 1; claim: boolean } {
  const travel = horizontalTravel(event)
  if (travel === 0) {
    return { state: state.paged ? state : SWIPE_START, page: 0, claim: false }
  }
  if (state.paged) return { state, page: 0, claim: true }
  const total = state.travel + travel
  const page = Math.abs(total) >= SWIPE_THRESHOLD ? (total > 0 ? 1 : -1) : 0
  return { state: { travel: total, paged: page !== 0 }, page, claim: true }
}

function innerScrollsX(target: EventTarget | null, root: HTMLElement, travel: number): boolean {
  for (
    let el = target instanceof Element ? target : null;
    el && el !== root;
    el = el.parentElement
  ) {
    if (!(el instanceof HTMLElement) || el.scrollWidth <= el.clientWidth) continue
    const overflow = getComputedStyle(el).overflowX
    if (overflow !== 'auto' && overflow !== 'scroll') continue
    const room = travel > 0 ? el.scrollWidth - el.clientWidth - el.scrollLeft : el.scrollLeft
    if (room > 1) return true
  }
  return false
}

const SWIPE_CLASSES = ['motion-in-from-end', 'motion-in-from-start'] as const

const CONTENT = '[data-slot="event-calendar-content"]'

export function useWheelSwipe(): void {
  const instance = useEventCalendar()
  const pending = useRef<-1 | 1 | null>(null)
  const shownFrom = useEventCalendarSelector((state) => state.visibleRange.start.getTime())

  useLayoutEffect(() => {
    const direction = pending.current
    pending.current = null
    if (direction === null) return
    const content = instance.internals.getRootEl()?.querySelector<HTMLElement>(CONTENT)
    if (!content) return
    content.classList.remove(...SWIPE_CLASSES)
    void content.offsetWidth
    content.classList.add(SWIPE_CLASSES[direction > 0 ? 0 : 1])
  }, [shownFrom, instance])

  useEffect(() => {
    const root = instance.internals.getRootEl()
    if (!root) return
    let state = SWIPE_START
    let lastEventTime: number | undefined
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey) return
      if (lastEventTime !== undefined && event.timeStamp - lastEventTime > SWIPE_IDLE_MS) {
        state = SWIPE_START
      }
      lastEventTime = event.timeStamp
      const travel = horizontalTravel(event)
      if (travel !== 0 && innerScrollsX(event.target, root, travel)) {
        state = { travel: 0, paged: true }
        return
      }
      const read = readSwipe(state, event)
      state = read.state
      if (read.claim) event.preventDefault()
      if (read.page === 0) return
      pending.current = read.page
      if (read.page > 0) instance.api.next()
      else instance.api.prev()
    }
    const onEnd = (event: AnimationEvent) => {
      const el = event.target
      if (el instanceof HTMLElement && el.matches(CONTENT)) el.classList.remove(...SWIPE_CLASSES)
    }
    root.addEventListener('wheel', onWheel, { passive: false })
    root.addEventListener('animationend', onEnd)
    return () => {
      root.removeEventListener('wheel', onWheel)
      root.removeEventListener('animationend', onEnd)
    }
  }, [instance])
}
