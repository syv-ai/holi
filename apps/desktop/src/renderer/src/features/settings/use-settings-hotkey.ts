import { useSetAtom } from 'jotai'
import { useEffect } from 'react'

import { matchHotkey } from '@/lib/hotkey'
import { openSettingsAtom } from '@/state/settings-section'

const SETTINGS_HOTKEY = '⌘,'

export function useSettingsHotkey(): void {
  const open = useSetAtom(openSettingsAtom)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !matchHotkey(event, SETTINGS_HOTKEY)) return
      event.preventDefault()
      open()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])
}
