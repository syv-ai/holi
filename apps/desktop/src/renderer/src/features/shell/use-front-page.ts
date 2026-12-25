import { atom, useAtomValue, useSetAtom, useStore } from 'jotai'
import { useEffect, useEffectEvent, useRef } from 'react'
import { toast } from '@/lib/toast'
import { DAILY_FRONT_PAGE } from '@holi/shared'

import type { MenuAction } from '@/composites/menu-actions'
import { useSettingsWrite } from '@/features/settings/use-vault-settings'
import { ensureTodaysDailyAtom } from '@/state/daily'
import { frontPageAtom, frontPageCandidateAtom, frontPageLayersAtom } from '@/state/front-page'
import { tabPath } from '@/state/tab-descriptor'
import { activeRemoteAtom, vaultNavigationKeyAtom } from '@/state/vaults'

const landedAtom = atom<ReadonlySet<string>>(new Set<string>())

export function useFrontPage({
  open,
  openNewTab,
}: {
  open: (key: string, beside: boolean) => void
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
    if (frontPage !== null && landing.current?.navigationKey === navigationKey)
      land(frontPage, navigationKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remote, frontPage, navigationKey, store])

  return (beside) => {
    const value = store.get(frontPageAtom)
    void openFrontPage(value ?? null, beside)
  }
}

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
