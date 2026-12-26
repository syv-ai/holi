import type { MouseEvent } from 'react'
import { toast as sonner } from 'sonner'

type ToastId = string | number

interface StayingToastOptions {
  id?: string
  description?: string
  action?: { label: string; onClick: (event: MouseEvent<HTMLButtonElement>) => void }
  onDismiss?: () => void
}

const staying = new Map<string, ToastId>()
const replaced = new Set<ToastId>()

function forget(id: ToastId): void {
  for (const [key, shown] of staying) if (key === id || shown === id) staying.delete(key)
}

function stay(
  tone: 'error' | 'warning',
  message: string,
  { id, description, action, onDismiss }: StayingToastOptions = {},
): ToastId {
  const key = id ?? (action === undefined ? JSON.stringify([tone, message, description]) : null)
  const before = key === null ? undefined : staying.get(key)
  const inFront = before !== undefined && sonner.getToasts().at(-1)?.id === before
  if (before !== undefined && !inFront) {
    replaced.add(before)
    sonner.dismiss(before)
  }
  const shown: ToastId = sonner[tone](message, {
    id: inFront ? before : undefined,
    description,
    duration: Number.POSITIVE_INFINITY,
    closeButton: true,
    action: action && {
      label: action.label,
      onClick: (event) => {
        forget(shown)
        action.onClick(event)
        if (event.defaultPrevented && key !== null && !staying.has(key)) staying.set(key, shown)
      },
    },
    onDismiss: () => {
      forget(shown)
      if (!replaced.delete(shown)) onDismiss?.()
    },
  })
  if (key !== null) staying.set(key, shown)
  return shown
}

export const toast = Object.assign(
  (...args: Parameters<typeof sonner>): ToastId => sonner(...args),
  {
    success: (...args: Parameters<typeof sonner.success>): ToastId => sonner.success(...args),
    info: (...args: Parameters<typeof sonner.info>): ToastId => sonner.info(...args),
    warning: (message: string, options?: StayingToastOptions): ToastId =>
      stay('warning', message, options),
    error: (message: string, options?: StayingToastOptions): ToastId =>
      stay('error', message, options),
    dismiss: (id?: ToastId): void => {
      if (id === undefined) {
        staying.clear()
        sonner.dismiss()
        return
      }
      const shown = (typeof id === 'string' ? staying.get(id) : undefined) ?? id
      forget(shown)
      sonner.dismiss(shown)
    },
  },
)
