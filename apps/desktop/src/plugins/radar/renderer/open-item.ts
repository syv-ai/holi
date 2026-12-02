/**
 * Where an item opens (docs/features/radar.md, What the person touches):
 * inside Holi wherever Holi has the place. A mail opens in Mail on its
 * thread, an invite in Calendar on its day, a note or meeting in its tab,
 * and a web page in a browser tab of Holi's own; only without the browser
 * part does a page go to the system's browser. A chase with no place of its
 * own (`shared/contact.ts`) opens a new message in Mail to whoever it waits
 * on, the address found in the person's mail. A conversation's card opens
 * the conversation itself: Claude Code resuming it in a new terminal of the
 * bottom panel, in its folder.
 *
 * Where an item came from (`useOpenSource`, the sheet's header) is the same
 * place, except that a chase opens what it was read from, not a message.
 */
import { useAtomValue, useSetAtom } from 'jotai'
import { toast } from 'sonner'
import {
  activeRemoteAtom,
  capClient,
  openAppAtom,
  openExternal,
  openPathAtom,
  runInPanelTerminalAtom,
  useHasCapability,
  type UiCapability,
} from '@/plugin-api'
import { chaseWho, mailtoTarget } from '../shared/contact'
import type { Item } from '../shared/rank'
import { radarCap } from './radar-cap'
import { message } from './state'

/** The one call Radar makes into the browser part, typed here as only this
 *  slice because a plugin never imports another. */
const browserCap = capClient<{
  'browser.open': UiCapability<{ url: string }, unknown>
}>('browser')

const BROWSER_OPEN = 'browser.open'

/** Mail is there to write in: the Google plugin is on in this vault. */
const MAIL_SEARCH = 'google.search'

type Place =
  | { kind: 'app'; app: 'mail' | 'calendar'; at: string; label: string }
  | { kind: 'path'; path: string; label: string }
  | { kind: 'page'; url: string; label: string }
  | { kind: 'write'; id: string; who: string; label: string }
  | { kind: 'conversation'; id: string; label: string }

/** What decides where something opens: an item, or what triage set aside
 *  (whose id is its signal's). */
type Openable = Pick<Item, 'source' | 'signalId' | 'url' | 'path' | 'due'> &
  Partial<Pick<Item, 'id' | 'kind' | 'stance' | 'who'>>

/** Where `item` opens, or null when it has no place of its own. */
function placeOf(item: Openable, browser: boolean, write: boolean): Place | null {
  const conversation: Place | null =
    item.source === 'chats' && item.id !== undefined
      ? { kind: 'conversation', id: item.id, label: 'Open the conversation' }
      : null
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
  if (write && item.id !== undefined && item.kind !== undefined) {
    const who = chaseWho({ ...item, kind: item.kind })
    if (who !== null) return { kind: 'write', id: item.id, who, label: `Write to ${who}` }
  }
  return conversation
}

type Opener = (item: Openable) => { label: string; open: () => void; write: boolean } | null

/** How to open an item: its button's label and what it does, or null. */
export function useOpenItem(): Opener {
  return useOpener(true)
}

/** How to open where an item came from: the mail, the page, the note, the
 *  conversation it was read from. */
export function useOpenSource(): Opener {
  return useOpener(false)
}

function useOpener(chase: boolean): Opener {
  const remote = useAtomValue(activeRemoteAtom)
  const openApp = useSetAtom(openAppAtom)
  const openPath = useSetAtom(openPathAtom)
  const runInTerminal = useSetAtom(runInPanelTerminalAtom)
  const browser = useHasCapability(BROWSER_OPEN) && remote !== null
  const mail = useHasCapability(MAIL_SEARCH) && remote !== null
  return (item) => {
    const place = placeOf(item, browser, chase && mail)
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
          return
        case 'write':
          if (remote === null) return
          void radarCap
            .contact(remote, { id: place.id })
            .then((to) => {
              if (to === null) {
                toast(`No address for ${place.who} in your mail`, {
                  description: 'The message is open with no one in To.',
                })
              }
              openApp('mail', to === null ? 'mailto:' : mailtoTarget(to))
            })
            .catch((e: unknown) => toast(`Could not find whom to write to: ${message(e)}`))
          return
        case 'conversation':
          if (remote === null) return
          void radarCap
            .resume(remote, { id: place.id })
            .then(({ command }) => runInTerminal(command))
            .catch((e: unknown) => toast(`Could not open the conversation: ${message(e)}`))
      }
    }
    return { label: place.label, open, write: place.kind === 'write' }
  }
}
