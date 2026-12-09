/**
 * Sending an open task to the program it belongs in (docs/features/radar.md,
 * Focus), and opening one there without sending it. Where it goes is the
 * pure `sendRouteOf`:
 *
 * - its Dash task waits on the person: the word is the task's answer (an
 *   empty word opens the task in Dash);
 * - it has a Dash task, or is one: Dash opens on it (a word goes to that
 *   task as its next turn);
 * - code work with no task: a new Dash task in the item's own project, told
 *   the person's word and Radar's brief; with no project to suggest, the
 *   start dialog asks which, and the task stays until it starts;
 * - a workflow step that happens away from Dash (the dev preview, the pull
 *   request, the deploy): that place, as main resolves it (`radar.where`,
 *   which starts the preview's service when it is not running), in the
 *   system's browser; a word runs as a background command;
 * - anything else: it opens where it lives (a mail in Mail, a note in its
 *   tab, a chase as a message to whom it waits on), and a word runs as a
 *   background command so an agent acts on it.
 *
 * The task leaves its slot at once and comes back if the send fails. Dash
 * is told once per press: a press while one is under way for the same task
 * does nothing, and main never sends a failed message twice.
 */
import { useAtomValue, useSetAtom } from 'jotai'
import { useRef } from 'react'
import { toast } from 'sonner'
import { activeRemoteAtom, openExternal } from '@/plugin-api'
import { briefOf } from '../../shared/brief'
import { dashReturnKey, sendRouteOf } from '../../shared/focus'
import type { Item } from '../../shared/rank'
import { useCommands } from '../commands'
import { useOpenItem } from '../open-item'
import { radarCap } from '../radar-cap'
import { refusalToast } from '../refusal-toast'
import { clarifyAtom, message, shownItemAtom } from '../state'
import { useStartDash } from '../work-on'
import { useDismissed, useSent } from './state'

/** The person's word, then Radar's brief: what a new Dash task is told. */
function briefed(word: string, item: Item): string {
  const brief = briefOf(item).trim()
  return word === '' ? brief : `${word}\n\n${brief}`
}

/** Go to where the item's step happens; false when it could not be opened. */
export function useGoToPlace(): (item: Item) => Promise<boolean> {
  const remote = useAtomValue(activeRemoteAtom)
  const startDash = useStartDash()
  const openTask = useOpenTask()
  return async (item) => {
    const place = item.flow?.place ?? null
    if (place === null || place.kind === 'source') {
      openTask(item)
      return true
    }
    if (place.kind === 'dash') return startDash(item)
    if (remote === null) return false
    try {
      const where = await radarCap.where(remote, { id: item.id })
      if (where.kind === 'url') openExternal(where.url)
      else if (where.kind === 'dash') return await startDash(item)
      else openTask(item)
      return true
    } catch (e) {
      refusalToast('Could not open where its step happens', e, item.title)
      return false
    }
  }
}

/** Open the dev preview a Pull request or Merge step offers beside its
 *  place (`flow.preview`): main starts its frontend, and the backend behind
 *  it, when they are not running (`radar.where` with `preview`), and gives
 *  the address once both answer; it opens in the browser. One click at a
 *  time per task; a refusal (a port somebody else holds, a service that did
 *  not start) is a toast, and the card stays as it is. */
export function useOpenPreview(): (item: Item) => Promise<void> {
  const remote = useAtomValue(activeRemoteAtom)
  const pending = useRef(new Set<string>())
  return async (item) => {
    const preview = item.flow?.preview
    if (remote === null || preview === undefined || pending.current.has(item.id)) return
    pending.current.add(item.id)
    try {
      const where = await radarCap.where(remote, { id: item.id, preview: true })
      if (where.kind !== 'url') throw new Error('it has no address')
      openExternal(where.url)
      if (!preview.running) {
        toast(`Started the preview at ${preview.where}`, { description: item.title })
      }
    } catch (e) {
      refusalToast('Could not open the preview', e, item.title)
    } finally {
      pending.current.delete(item.id)
    }
  }
}

/** Open a task where it lives without sending it: its place, its Dash task,
 *  else its sheet. */
export function useOpenTask(): (item: Item) => void {
  const openItem = useOpenItem()
  const startDash = useStartDash()
  const show = useSetAtom(shownItemAtom)
  return (item) => {
    const where = openItem(item)
    if (where !== null) where.open()
    else if (item.kind === 'dash-task' || item.dash !== undefined) void startDash(item)
    else show(item.id)
  }
}

export function useSendTask(): (item: Item, word: string) => Promise<void> {
  const remote = useAtomValue(activeRemoteAtom)
  const startDash = useStartDash()
  const openItem = useOpenItem()
  const commands = useCommands()
  const show = useSetAtom(shownItemAtom)
  const clarify = useSetAtom(clarifyAtom)
  const { mark, unmark } = useSent()
  const { dismiss } = useDismissed()
  const goTo = useGoToPlace()
  // The tasks being sent now: a second press waits for the first.
  const sending = useRef(new Set<string>())

  const toSource = async (item: Item, word: string): Promise<boolean> => {
    const where = openItem(item)
    if (where === null && word === '') {
      // Nowhere to open it and nothing to do: its sheet, and it stays.
      show(item.id)
      return false
    }
    where?.open()
    const ran = word === '' ? true : await commands.run(item, word)
    if (ran) {
      toast(word === '' ? 'Opened where it lives' : 'Radar is on it', {
        description: item.title,
        action: { label: 'Show it again', onClick: () => unmark(item.id) },
      })
    }
    return ran
  }

  const toPlace = async (item: Item, word: string): Promise<boolean> => {
    if (!(await goTo(item))) return false
    const ran = word === '' ? true : await commands.run(item, word)
    if (ran) {
      toast(word === '' ? 'Opened where its step happens' : 'Radar is on it', {
        description: item.title,
        action: { label: 'Show it again', onClick: () => unmark(item.id) },
      })
    }
    return ran
  }

  const toNewDash = async (item: Item, word: string): Promise<boolean> => {
    if (remote === null) return false
    let suggested: string | null
    try {
      suggested = (await radarCap.dashProjects(remote, { id: item.id })).suggested
    } catch (e) {
      toast(`Dash could not take it: ${message(e)}`)
      return false
    }
    if (suggested === null) {
      // Which Dash project is the person's to say: the start dialog asks,
      // with their word written in.
      clarify({ item, on: 'dash', note: word, project: '', closeOld: false })
      return false
    }
    return startDash(item, { project: suggested, prompt: briefed(word, item) })
  }

  return async (item, word) => {
    if (sending.current.has(item.id)) return
    sending.current.add(item.id)
    const said = word.trim()
    // Out of its slot at once; what came back for it before is answered.
    mark(item)
    const back = dashReturnKey(item)
    if (back !== null) dismiss([back])
    try {
      const route = sendRouteOf(item)
      // The Dash task a word goes to: the one that waits, else the item's
      // own, else the task the item is.
      const task =
        route.to === 'dash-answer'
          ? route.task
          : (item.dash?.task ??
            (item.kind === 'dash-task' ? item.signalId.replace(/^dash:/, '') : undefined))
      const ok =
        route.to === 'source'
          ? await toSource(item, said)
          : route.to === 'place'
            ? await toPlace(item, said)
            : route.to === 'dash-new'
              ? await toNewDash(item, said)
              : said !== '' && task !== undefined
                ? await startDash(item, { task, prompt: said })
                : await startDash(item)
      if (!ok) unmark(item.id)
    } finally {
      sending.current.delete(item.id)
    }
  }
}
