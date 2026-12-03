/**
 * Where an item opens (docs/features/radar.md, What the person touches): a
 * mail in the system's Mail app on its thread (`radar.reveal`, by the
 * newest message's Message-ID), an invite in Calendar on its day, a note or
 * meeting in its tab, and a web page in the system's browser, where the
 * person is signed in. A chase with no place of its own
 * (`shared/contact.ts`) opens a new message in the system's mail app to
 * whoever it waits on, the address found in the person's mail. A conversation's card opens the
 * conversation where it lives (`radar.conversation`): its Dash task when
 * Dash has one on its branch, else the Claude app on the session.
 *
 * Where an item came from (`useOpenSource`, the sheet's header) is the same
 * place, except that a chase opens what it was read from, not a message.
 * Where a line of a case's log took place (`useOpenPlace`) opens the same
 * ways, by the place the note keeps (`shared/log-place.ts`).
 */
import { useAtomValue, useSetAtom } from 'jotai'
import { toast } from 'sonner'
import {
  activeRemoteAtom,
  openAppAtom,
  openExternal,
  openPathAtom,
  useHasCapability,
} from '@/plugin-api'
import { chaseWho, mailtoTarget } from '../shared/contact'
import { targetOf, type LogPlace } from '../shared/log-place'
import { viewItems, type Item } from '../shared/rank'
import { radarCap } from './radar-cap'
import { message, radarAtom, shownItemAtom } from './state'

/** Mail is there to write in: the Google plugin is on in this vault. */
const MAIL_SEARCH = 'google.search'

type Place =
  | { kind: 'mail'; href: string; label: string }
  | { kind: 'calendar'; at: string; label: string }
  | { kind: 'path'; path: string; label: string }
  | { kind: 'page'; url: string; label: string }
  | { kind: 'write'; id: string; who: string; label: string }
  | { kind: 'conversation'; id: string; label: string }

/** What decides where something opens: an item, or what triage set aside
 *  (whose id is its signal's). */
type Openable = Pick<Item, 'source' | 'signalId' | 'url' | 'path' | 'due'> &
  Partial<Pick<Item, 'id' | 'kind' | 'stance' | 'who'>>

/** Where `item` opens, or null when it has no place of its own. */
function placeOf(item: Openable, write: boolean): Place | null {
  const conversation: Place | null =
    item.source === 'chats' && item.id !== undefined
      ? { kind: 'conversation', id: item.id, label: 'Open the conversation' }
      : null
  if (item.source === 'mail' && item.signalId.startsWith('mail:')) {
    return { kind: 'mail', href: item.signalId, label: 'Open in Mail' }
  }
  if (item.source === 'calendar' && item.due !== undefined) {
    return { kind: 'calendar', at: item.due, label: 'Open in Calendar' }
  }
  if (item.path !== undefined) return { kind: 'path', path: item.path, label: 'Open in Holi' }
  if (item.url !== undefined) return { kind: 'page', url: item.url, label: 'Open in your browser' }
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
  const mail = useHasCapability(MAIL_SEARCH) && remote !== null
  return (item) => {
    const place = placeOf(item, chase && mail)
    if (place === null) return null
    const open = () => {
      switch (place.kind) {
        case 'mail':
          if (remote === null) return
          void radarCap
            .reveal(remote, { href: place.href })
            .catch((e: unknown) => toast(`Mail could not open it: ${message(e)}`))
          return
        case 'calendar':
          return openApp('calendar', place.at)
        case 'path':
          return openPath(place.path)
        case 'page':
          return openExternal(place.url)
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
              openExternal(to === null ? 'mailto:' : mailtoTarget(to))
            })
            .catch((e: unknown) => toast(`Could not find whom to write to: ${message(e)}`))
          return
        case 'conversation':
          if (remote === null) return
          void radarCap
            .conversation(remote, { id: place.id })
            .catch((e: unknown) => toast(`Could not open the conversation: ${message(e)}`))
      }
    }
    return { label: place.label, open, write: place.kind === 'write' }
  }
}

/** How to open where a case's log line took place, on `date` (its day, for
 *  Calendar); null when it has no place that opens. */
export function useOpenPlace(): (place: LogPlace, date?: string) => (() => void) | null {
  const remote = useAtomValue(activeRemoteAtom)
  const radar = useAtomValue(radarAtom)
  const openApp = useSetAtom(openAppAtom)
  const openPath = useSetAtom(openPathAtom)
  const show = useSetAtom(shownItemAtom)
  const reveal = (href: string) => {
    if (remote === null) return
    void radarCap
      .reveal(remote, { href })
      .catch((e: unknown) => toast(`Could not open it: ${message(e)}`))
  }
  return (place, date) => {
    const target = targetOf(place.href)
    switch (target?.kind) {
      case undefined:
        return null
      case 'page':
        return () => openExternal(target.url)
      case 'mail':
      case 'dash':
      case 'conversation':
        return () => reveal(place.href)
      case 'calendar':
        return date === undefined ? null : () => openApp('calendar', `${date}T12:00:00`)
      case 'path':
        return () => openPath(target.path)
      case 'item': {
        // Only while it is open: a closed item has no sheet.
        const item =
          radar === null
            ? undefined
            : viewItems(radar.view).find((i) => i.id === target.id || i.signalId === target.id)
        return item === undefined ? null : () => show(item.id)
      }
    }
  }
}
