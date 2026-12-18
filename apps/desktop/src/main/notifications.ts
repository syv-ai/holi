import { Notification } from 'electron'

export interface NativeNotice {
  title: string
  body: string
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
