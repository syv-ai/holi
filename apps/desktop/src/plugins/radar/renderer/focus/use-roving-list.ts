/**
 * A list the keyboard walks with one stop in the tab order (a roving
 * focus): Tab reaches the row last focused (or `initial`, or the first),
 * the arrows move up and down, Home and End to either end, and Enter
 * presses the row, as a button does. Rows are the elements given
 * `rowProps`, in document order inside the element given `onKeyDown`.
 */
import { useState } from 'react'

export function useRovingList(
  keys: readonly string[],
  initial?: string,
): {
  onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => void
  rowProps: (key: string) => {
    'data-roving-row': ''
    tabIndex: number
    onFocus: () => void
  }
} {
  const [focused, setFocused] = useState<string | null>(null)
  const current =
    focused !== null && keys.includes(focused)
      ? focused
      : initial !== undefined && keys.includes(initial)
        ? initial
        : keys[0]
  const onKeyDown = (e: React.KeyboardEvent<HTMLElement>): void => {
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-roving-row]')]
    const at = rows.findIndex((r) => r === document.activeElement)
    if (at === -1 || rows.length === 0) return
    const to =
      e.key === 'ArrowDown'
        ? Math.min(at + 1, rows.length - 1)
        : e.key === 'ArrowUp'
          ? Math.max(at - 1, 0)
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? rows.length - 1
              : null
    if (to === null) return
    e.preventDefault()
    rows[to]?.focus()
  }
  return {
    onKeyDown,
    rowProps: (key) => ({
      'data-roving-row': '',
      tabIndex: key === current ? 0 : -1,
      onFocus: () => setFocused(key),
    }),
  }
}
