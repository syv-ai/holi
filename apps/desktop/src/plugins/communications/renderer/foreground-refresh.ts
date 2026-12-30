import { useEffect, useRef } from 'react'

const interval = 60_000
const maxBackoff = 5 * 60_000

export function useForegroundRefresh(
  enabled: boolean,
  refresh: () => Promise<number | null | undefined>,
  ready = true,
) {
  const refreshRef = useRef(refresh)
  refreshRef.current = refresh
  useEffect(() => {
    if (!enabled || !ready) return
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let inFlight = false
    let failures = 0
    let due = Date.now() + interval
    const visible = () => document.visibilityState === 'visible'
    const schedule = () => {
      if (timer) clearTimeout(timer)
      if (!stopped && visible() && !inFlight)
        timer = setTimeout(() => void run(), Math.max(0, due - Date.now()))
    }
    const run = async () => {
      if (stopped || !visible() || inFlight) return
      inFlight = true
      try {
        const retryAfter = await refreshRef.current()
        failures = retryAfter === undefined ? 0 : failures + 1
        const delay =
          typeof retryAfter === 'number'
            ? retryAfter
            : failures
              ? Math.min(interval * 2 ** (failures - 1), maxBackoff)
              : interval
        due = Date.now() + Math.max(interval, delay)
      } catch {
        failures++
        due = Date.now() + Math.min(interval * 2 ** (failures - 1), maxBackoff)
      } finally {
        inFlight = false
        schedule()
      }
    }
    const onVisibility = () => {
      if (!visible()) {
        if (timer) clearTimeout(timer)
        timer = undefined
      } else schedule()
    }
    document.addEventListener('visibilitychange', onVisibility)
    schedule()
    return () => {
      stopped = true
      if (timer) clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [enabled, ready])
}
