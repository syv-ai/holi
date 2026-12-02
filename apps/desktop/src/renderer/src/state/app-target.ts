/**
 * Opening an app's tab at one thing in it (docs/features/tabs-panes.md, How
 * it works): Radar opens Mail on a thread or Calendar on a day. Core carries
 * the ask and never reads it; the app says what `at` means, and takes it
 * once, so opening the app later shows it as it was.
 */
import { atom, useAtomValue, useSetAtom } from 'jotai'
import { useEffect } from 'react'
import { openTabAtom } from './shell-tabs'

/** What each app was asked to show and has not shown yet, by its id. */
const pendingAtom = atom<Readonly<Record<string, string>>>({})

/** Bring the app `app` forward on `at`. */
export const openAppAtom = atom(null, (_get, set, app: string, at: string): void => {
  set(pendingAtom, (p) => ({ ...p, [app]: at }))
  set(openTabAtom, { kind: 'app', id: app })
})

/** In the app `app`: `show` runs once for each thing it is opened at, as
 *  soon as it is mounted to show it. */
export function useAppTarget(app: string, show: (at: string) => void): void {
  const at = useAtomValue(pendingAtom)[app]
  const setPending = useSetAtom(pendingAtom)
  useEffect(() => {
    if (at === undefined) return
    // Taken at once, so the next render has nothing to show again.
    setPending(({ [app]: _taken, ...rest }) => rest)
    show(at)
  }, [app, at, setPending, show])
}
