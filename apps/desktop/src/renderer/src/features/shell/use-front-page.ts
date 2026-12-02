/**
 * The front page in the shell (docs/features/home.md): the vault opens on it
 * once per app session, the sidebar's Front page button brings it forward,
 * and a tab's menu sets it. What it is, and which answer wins, is
 * `state/front-page.ts`.
 */
import { atom, useAtomValue, useSetAtom, useStore } from 'jotai'
import { useEffect, useEffectEvent, useRef } from 'react'
import { toast } from 'sonner'
import { DAILY_FRONT_PAGE } from '@holi/shared'

import type { MenuAction } from '@/composites/menu-actions'
import { useSettingsWrite } from '@/features/settings/use-vault-settings'
import { ensureTodaysDailyAtom } from '@/state/daily'
import { frontPageAtom, frontPageCandidateAtom, frontPageLayersAtom } from '@/state/front-page'
import { tabPath } from '@/state/tab-descriptor'
import { activeRemoteAtom, vaultNavigationKeyAtom } from '@/state/vaults'

/** The vaults this app session has opened on their front page already: a
 *  vault switched back to keeps the tabs it was left with. */
const landedAtom = atom<ReadonlySet<string>>(new Set<string>())

export function useFrontPage({
  open,
  openNewTab,
}: {
  /** Open a vault path or a view's key, beside the focused tab or not. */
  open: (key: string, beside: boolean) => void
  /** A New tab, which is what a vault with no front page opens on. */
  openNewTab: (beside: boolean) => void
}): (beside: boolean) => void {
  const store = useStore()
  const remote = useAtomValue(activeRemoteAtom)
  const frontPage = useAtomValue(frontPageAtom)
  const ensureDaily = useSetAtom(ensureTodaysDailyAtom)

  async function openFrontPage(
    value: string | null,
    beside: boolean,
    expectedNavigation = store.get(vaultNavigationKeyAtom),
  ) {
    if (value === null) return openNewTab(beside)
    if (value !== DAILY_FRONT_PAGE) return open(tabPath(value) ?? value, beside)
    const from = store.get(activeRemoteAtom)
    try {
      const path = await ensureDaily()
      // A vault switch or newer navigation owns the view now.
      if (
        path !== null &&
        store.get(activeRemoteAtom) === from &&
        store.get(vaultNavigationKeyAtom) === expectedNavigation
      )
        open(path, beside)
    } catch {
      toast.error('Couldn’t open today’s note. Check that the vault is reachable, then try again.')
    }
  }

  // Launch: the first time this session shows the vault, once its settings
  // and files are read, it opens on its front page. With none it stays as it
  // was restored, on its tabs or a New tab.
  const navigationKey = useAtomValue(vaultNavigationKeyAtom)
  const landing = useRef<{ remote: string; navigationKey: string } | null>(null)
  const land = useEffectEvent(
    (value: string, expectedNavigation: string) =>
      void openFrontPage(value, false, expectedNavigation),
  )
  useEffect(() => {
    if (remote === null) return
    if (landing.current?.remote !== remote) {
      landing.current = { remote, navigationKey }
    }
    if (frontPage === undefined) return
    const landed = store.get(landedAtom)
    if (landed.has(remote)) return
    store.set(landedAtom, new Set([...landed, remote]))
    // A navigation made while settings or the snapshot was loading owns the
    // requested view, not the automatic landing.
    if (frontPage !== null && landing.current?.navigationKey === navigationKey)
      land(frontPage, navigationKey)
    // `land` is an effect event, never a dependency; this lint predates them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remote, frontPage, navigationKey, store])

  return (beside) => {
    const value = store.get(frontPageAtom)
    void openFrontPage(value ?? null, beside)
  }
}

/** Set as front page, For me or As vault default, for the view under `key`:
 *  a menu's submenu (`MenuAction`), or null for a tab that cannot be one.
 *  Each is checked while it is that answer; unchecking it resets it. */
export function useFrontPageMenu(key: string | null): MenuAction | null {
  const candidate = useAtomValue(frontPageCandidateAtom)
  const layers = useAtomValue(frontPageLayersAtom)
  const write = useSettingsWrite()
  const value = key === null ? null : candidate(key)
  if (value === null || layers === null) return null
  return {
    kind: 'sub',
    label: 'Set as front page',
    items: [
      {
        kind: 'check',
        label: 'For me',
        checked: layers.user === value,
        toggle: () => void write('frontPage', layers.user === value ? null : value, 'local'),
      },
      {
        kind: 'check',
        label: 'As vault default',
        checked: layers.vault === value,
        toggle: () => void write('frontPage', layers.vault === value ? null : value, 'committed'),
      },
    ],
  }
}
