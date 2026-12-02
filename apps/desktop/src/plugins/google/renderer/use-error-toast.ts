import { useCallback, useEffect, useId, useRef } from 'react'
import { toast } from 'sonner'

interface ErrorToastOptions {
  /** The one thing to do about it, as the toast's button: Retry, Reconnect. */
  action?: { label: string; onClick: () => void }
  /** Partial results are a warning; a failure is an error. */
  tone?: 'error' | 'warning'
  /** The person closed it, or it timed out. */
  onClose?: () => void
}

/**
 * Raise a held error as a toast rather than printing it where the part
 * failed (docs/ui-system.md, States). One toast per caller: a new message
 * replaces the last, and the toast leaves when the error clears or the caller
 * unmounts. The returned function shows the same message again, for a second
 * attempt that failed the same way.
 *
 * The error stays state the caller owns, so the control that failed can keep
 * showing it (a destructive icon) after the toast has gone.
 */
export function useErrorToast(
  name: string,
  message: string | null,
  options: ErrorToastOptions = {},
): () => void {
  const base = `${name}${useId()}`
  const latest = useRef({ message, options })
  latest.current = { message, options }
  /** The toast up now. Each raise gets an id of its own: sonner dismisses on
   *  the next frame, so reusing one would let a dismissal meant for the last
   *  toast take the next one with it. */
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
    // Only when the person closed it or it timed out: a toast this hook
    // retired itself is already accounted for.
    const close = () => {
      if (raised.current !== id) return
      raised.current = null
      latest.current.options.onClose?.()
    }
    toast[tone](shown, {
      id,
      // One with a fix stays until it is used, dismissed or no longer true.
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
