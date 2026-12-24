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

function forget(id: ToastId): void {
  for (const [key, shown] of staying) if (key === id || shown === id) staying.delete(key)
}

function stay(
  tone: 'error' | 'warning',
  message: string,
  { id, description, action, onDismiss }: StayingToastOptions = {},
): ToastId {
  const key = id ?? JSON.stringify([tone, message, description])
  const shown: ToastId = sonner[tone](message, {
    id: staying.get(key),
    description,
    duration: Number.POSITIVE_INFINITY,
    closeButton: true,
    action: action && {
      label: action.label,
      onClick: (event) => {
        forget(shown)
        action.onClick(event)
        if (event.defaultPrevented && !staying.has(key)) staying.set(key, shown)
      },
    },
    onDismiss: () => {
      forget(shown)
      onDismiss?.()
    },
  })
  staying.set(key, shown)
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
