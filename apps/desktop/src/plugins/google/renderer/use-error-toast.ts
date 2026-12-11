import { useCallback, useEffect, useId, useRef } from 'react'
import { toast } from 'sonner'

interface ErrorToastOptions {
  action?: { label: string; onClick: () => void }
  tone?: 'error' | 'warning'
  onClose?: () => void
}

export function useErrorToast(
  name: string,
  message: string | null,
  options: ErrorToastOptions = {},
): () => void {
  const base = `${name}${useId()}`
  const latest = useRef({ message, options })
  latest.current = { message, options }
  const raised = useRef<string | null>(null)
  const count = useRef(0)
  const retire = useCallback(() => {
    if (raised.current === null) return
    toast.dismiss(raised.current)
    raised.current = null
  }, [])
  const show = useCallback(() => {
    const { message: shown, options: current } = latest.current
    if (shown === null) return
    retire()
    const id = `${base}:${++count.current}`
    raised.current = id
    const { action, tone = 'error' } = current
    const close = () => {
      if (raised.current !== id) return
      raised.current = null
      latest.current.options.onClose?.()
    }
    toast[tone](shown, {
      id,
      duration: action === undefined ? undefined : Number.POSITIVE_INFINITY,
      closeButton: true,
      action:
        action === undefined
          ? undefined
          : { label: action.label, onClick: () => latest.current.options.action?.onClick() },
      onDismiss: close,
      onAutoClose: close,
    })
  }, [base, retire])
  useEffect(() => {
    if (message === null) retire()
    else show()
  }, [message, show, retire])
  useEffect(() => retire, [retire])
  return show
}
