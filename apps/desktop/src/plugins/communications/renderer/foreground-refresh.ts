import { useCallback, useEffect, useRef } from 'react'

const interval = 60_000
const maxBackoff = 5 * 60_000

type RefreshResult = number | null | undefined

export function useForegroundRefresh(
  enabled: boolean,
  refresh: (signal: AbortSignal) => Promise<RefreshResult>,
  ready = true,
) {
  const refreshRef = useRef(refresh)
  const scheduleRef = useRef<() => void>(() => {})
  const due = useRef(0)
  const failures = useRef(0)
  const running = useRef<AbortController | undefined>(undefined)
  refreshRef.current = refresh
  const record = useCallback((retryAfter: RefreshResult) => {
    failures.current = retryAfter === undefined ? 0 : failures.current + 1
    const backoff = failures.current
      ? Math.min(interval * 2 ** (failures.current - 1), maxBackoff)
      : interval
    due.current = Date.now() + Math.max(interval, retryAfter ?? backoff)
    scheduleRef.current()
  }, [])

  useEffect(() => {
    if (!enabled || !ready) return
    if (!due.current) due.current = Date.now() + interval
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const visible = () => document.visibilityState === 'visible'
    const schedule = () => {
      clearTimeout(timer)
      if (!stopped && visible() && !running.current)
        timer = setTimeout(() => void run(), Math.max(0, due.current - Date.now()))
    }
    const run = async () => {
      if (stopped || !visible() || running.current) return
      const controller = new AbortController()
      running.current = controller
      due.current = Date.now() + interval
      try {
        const retryAfter = await refreshRef.current(controller.signal)
        if (!controller.signal.aborted || typeof retryAfter === 'number') record(retryAfter)
      } catch {
        if (!controller.signal.aborted) record(null)
      } finally {
        running.current = undefined
        scheduleRef.current()
      }
    }
    const onVisibility = () => {
      if (!visible()) running.current?.abort()
      schedule()
    }
    scheduleRef.current = schedule
    document.addEventListener('visibilitychange', onVisibility)
    schedule()
    return () => {
      stopped = true
      clearTimeout(timer)
      running.current?.abort()
      scheduleRef.current = () => {}
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [enabled, ready, record])

  return record
}
