/**
 * The chat's keys (docs/features/radar.md, Ask Radar), live while its input
 * is on screen, in Focus or docked beside the board:
 *
 * - / puts the cursor in the input, outside a text field and the terminal.
 * - ⇧⌘O (Ctrl Shift O) opens the scope picker.
 *
 * Neither is in the shell's table or the menu's accelerators
 * (docs/features/keyboard-shortcuts.md), and / only fires where nothing
 * types.
 */
import { useSetAtom } from 'jotai'
import { useEffect, useRef, type RefObject } from 'react'
import { scopePickerAtom } from './state'

/** The keys, as `IconButton`'s and `ShortcutKeys`' `shortcut` takes them. */
export const CHAT_KEYS = {
  input: ['/'],
  scopes: ['mod', 'shift', 'O'],
} as const

/** The input the `/` key focuses, marked so. */
export const CHAT_INPUT = 'data-chat-input'

/** Whether a key landed where it types: a field, an editor, the terminal. */
function typing(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  if (target.closest('.xterm, [contenteditable]:not([contenteditable="false"])') !== null) {
    return true
  }
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true
  return (
    target instanceof HTMLInputElement && !['checkbox', 'radio', 'button'].includes(target.type)
  )
}

/** The chat's keys, live while `root` is on screen. */
export function useChatKeys(root: RefObject<HTMLElement | null>): void {
  const setPicker = useSetAtom(scopePickerAtom)
  // The listener stays; what it does reads the latest render.
  const latest = useRef(setPicker)
  latest.current = setPicker

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = root.current
      if (e.defaultPrevented || el === null || !el.isConnected) return
      if (el.closest('[hidden], [inert]') !== null) return
      if (document.querySelector('[role="dialog"][data-state="open"]') !== null) return
      const mod = e.metaKey || e.ctrlKey
      if (mod && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'o') {
        e.preventDefault()
        latest.current(true)
        return
      }
      if (mod || e.altKey || typing(e.target) || e.key !== '/') return
      const input = el.querySelector<HTMLInputElement>(`input[${CHAT_INPUT}]`)
      if (input === null) return
      e.preventDefault()
      input.focus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [root])
}
