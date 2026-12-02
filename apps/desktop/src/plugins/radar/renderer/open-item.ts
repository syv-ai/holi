/**
 * Where an item opens (docs/features/radar.md, What the person touches):
 * inside Holi wherever Holi has the place. A mail opens in Mail on its
 * thread, an invite in Calendar on its day, a note or meeting in its tab,
 * and a web page in a browser tab of Holi's own; only without the browser
 * part does a page go to the system's browser.
 */
import { useAtomValue, useSetAtom } from 'jotai'
import { toast } from 'sonner'
import {
  activeRemoteAtom,
  capClient,
  openAppAtom,
  openExternal,
  openPathAtom,
  useHasCapability,
  type UiCapability,
} from '@/plugin-api'
import type { Item } from '../shared/rank'
import { message } from './state'

/** The one call Radar makes into the browser part, typed here as only this
 *  slice because a plugin never imports another. */
const browserCap = capClient<{
  'browser.open': UiCapability<{ url: string }, unknown>
}>('browser')

const BROWSER_OPEN = 'browser.open'

type Place =
  | { kind: 'app'; app: 'mail' | 'calendar'; at: string; label: string }
  | { kind: 'path'; path: string; label: string }
  | { kind: 'page'; url: string; label: string }

/** What decides where something opens: an item, or what triage set aside
 *  (whose id is its signal's). */
type Openable = Pick<Item, 'source' | 'signalId' | 'url' | 'path' | 'due'>

/** Where `item` opens, or null when it has no place of its own. */
function placeOf(item: Openable, browser: boolean): Place | null {
  if (item.source === 'mail' && item.signalId.startsWith('mail:')) {
    const thread = item.signalId.replace(/^mail:(sent:)?/, '')
    return { kind: 'app', app: 'mail', at: thread, label: 'Open in Mail' }
  }
  if (item.source === 'calendar' && item.due !== undefined) {
    return { kind: 'app', app: 'calendar', at: item.due, label: 'Open in Calendar' }
  }
  if (item.path !== undefined) return { kind: 'path', path: item.path, label: 'Open in Holi' }
  if (item.url !== undefined) {
    return {
      kind: 'page',
      url: item.url,
      label: browser ? 'Open in a Holi tab' : 'Open in your browser',
    }
  }
  return null
}

/** How to open an item: its button's label and what it does, or null. */
export function useOpenItem(): (item: Openable) => { label: string; open: () => void } | null {
  const remote = useAtomValue(activeRemoteAtom)
  const openApp = useSetAtom(openAppAtom)
  const openPath = useSetAtom(openPathAtom)
  const browser = useHasCapability(BROWSER_OPEN) && remote !== null
  return (item) => {
    const place = placeOf(item, browser)
    if (place === null) return null
    const open = () => {
      switch (place.kind) {
        case 'app':
          return openApp(place.app, place.at)
        case 'path':
          return openPath(place.path)
        case 'page':
          if (!browser || remote === null) return openExternal(place.url)
          void browserCap.open(remote, { url: place.url }).catch((e: unknown) => {
            toast(`Could not open it in Holi: ${message(e)}`)
          })
      }
    }
    return { label: place.label, open }
  }
}
