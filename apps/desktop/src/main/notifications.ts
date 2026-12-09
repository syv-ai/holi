/**
 * Holi's one way to put a native notification on screen: the reminders'
 * notifier and the plugins' `notify` (`plugin-api.ts`) both come through here.
 *
 * **Retain each live `Notification` until macOS is done with it.** One dropped
 * from scope before it is presented can be garbage-collected and then silently
 * never appears, a documented Electron gotcha, and the reason a `.show()` in a
 * loop over locals can fire without a banner. A reference is held from
 * `show()` until the OS reports it closed, clicked or failed.
 */
import { Notification } from 'electron'

export interface NativeNotice {
  title: string
  body: string
  /** Runs when the person clicks it. */
  onClick?: () => void
  replaceKey?: object
  onRetire?: () => void
}

const live = new Set<Notification>()
const keyed = new Map<object, { notification: Notification; retire(): void }>()

export function showNotification({
  title,
  body,
  onClick,
  replaceKey,
  onRetire,
}: NativeNotice): void {
  const n = new Notification({ title, body })
  let current = true
  const retire = (): void => {
    if (!current) return
    current = false
    live.delete(n)
    if (replaceKey !== undefined && keyed.get(replaceKey)?.notification === n)
      keyed.delete(replaceKey)
    onRetire?.()
  }
  if (replaceKey !== undefined) {
    const previous = keyed.get(replaceKey)
    if (previous !== undefined) {
      previous.retire()
      previous.notification.close()
    }
    keyed.set(replaceKey, { notification: n, retire })
  }
  live.add(n)
  n.on('click', () => {
    if (!current) return
    retire()
    onClick?.()
  })
  n.on('close', retire)
  n.on('failed', retire)
  try {
    n.show()
  } catch (error) {
    retire()
    throw error
  }
}
