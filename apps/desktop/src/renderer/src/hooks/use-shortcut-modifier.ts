import { useEffect, useState } from 'react'
import { isMac } from '@/lib/platform'

export function useShortcutModifierHeld(): boolean {
  const [held, setHeld] = useState(false)

  useEffect(() => {
    const update = (event: KeyboardEvent) => setHeld(isMac() ? event.metaKey : event.ctrlKey)
    const clear = () => setHeld(false)
    const visibilityChanged = () => {
      if (document.visibilityState !== 'visible') clear()
    }
    window.addEventListener('keydown', update, true)
    window.addEventListener('keyup', update, true)
    window.addEventListener('blur', clear)
    document.addEventListener('visibilitychange', visibilityChanged)
    return () => {
      window.removeEventListener('keydown', update, true)
      window.removeEventListener('keyup', update, true)
      window.removeEventListener('blur', clear)
      document.removeEventListener('visibilitychange', visibilityChanged)
    }
  }, [])

  return held
}
