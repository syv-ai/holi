import { SPLIT_FOCUS_EVENTS, type NativeSplitFocus } from '@holi/shared'
import { activeRemoteAtom } from '@/state/vaults'
import { useSetAtom, useStore } from 'jotai'
import { useEffect, useRef } from 'react'

import { isMac } from '@/lib/platform'
import { keyTargetOf, resolveShortcut } from '@/lib/shortcuts'
import { dialogOpen } from '@/lib/dialog-open'
import {
  dispatchNativeSplitFocusAtom,
  handlersAtom,
  hostHintKeyAtom,
  liveShortcutIdsAtom,
  shortcutTableAtom,
  type ShortcutHandler,
  type Slot,
} from '@/state/shortcuts'

export function useShortcutHandlers(
  handlers: Readonly<Record<string, ShortcutHandler | undefined>>,
): void {
  const setHandlers = useSetAtom(handlersAtom)
  const latest = useRef(handlers)
  latest.current = handlers
  const ids = Object.keys(handlers)
    .filter((id) => handlers[id] !== undefined)
    .sort()
    .join('\n')

  useEffect(() => {
    if (ids === '') return
    const slots = ids
      .split('\n')
      .map((id): [string, Slot] => [
        id,
        { current: (index, key) => latest.current[id]?.(index, key) },
      ])
    setHandlers((map) => {
      const next = new Map(map)
      for (const [id, slot] of slots) next.set(id, [...(next.get(id) ?? []), slot])
      return next
    })
    return () =>
      setHandlers((map) => {
        const next = new Map(map)
        for (const [id, slot] of slots) {
          const rest = (next.get(id) ?? []).filter((s) => s !== slot)
          if (rest.length > 0) next.set(id, rest)
          else next.delete(id)
        }
        return next
      })
  }, [ids, setHandlers])
}

export function useShortcutDispatcher(): void {
  const store = useStore()

  useEffect(() => {
    const run = (id: string, index: number, key?: KeyboardEvent): void => {
      const slots = store.get(handlersAtom).get(id)
      slots?.[slots.length - 1]?.current(index, key)
    }
    const listener =
      (capture: boolean) =>
      (e: KeyboardEvent): void => {
        if (capture && store.get(hostHintKeyAtom)?.(e)) {
          e.preventDefault()
          e.stopPropagation()
          return
        }
        const match = resolveShortcut(
          e,
          {
            mac: isMac(),
            target: keyTargetOf(e.composedPath()[0] ?? e.target),
            dialogOpen: dialogOpen(),
            live: store.get(liveShortcutIdsAtom),
            capture,
          },
          store.get(shortcutTableAtom),
        )
        if (match === null) return
        e.preventDefault()
        if (capture) e.stopPropagation()
        run(match.shortcut.id, match.index, e)
      }
    const onKey = listener(false)
    const onCapturedKey = listener(true)
    window.addEventListener('keydown', onKey)
    window.addEventListener('keydown', onCapturedKey, true)
    const offNative = window.holi?.plugin.on(SPLIT_FOCUS_EVENTS, (event) => {
      if (event.remote === store.get(activeRemoteAtom) && event.name === 'key')
        store.set(dispatchNativeSplitFocusAtom, event.payload as NativeSplitFocus)
    })
    const offMenu = window.holi?.menu?.onCommand((id) => run(id, 0))
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keydown', onCapturedKey, true)
      offMenu?.()
      offNative?.()
    }
  }, [store])
}
