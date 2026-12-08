/**
 * Commands (docs/features/radar.md, Ask Radar): a one-line word about an item
 * runs as a background session of its own (`AgentService.begin`), briefed to
 * act now (`commandPrompt`), with no tab opening. While it runs it is listed
 * (`runningCommandsAtom`) and kept per vault on this machine; once its turn
 * is over it is stopped and forgotten, after a reload or a vault switch too;
 * what it did is a receipt (`holi radar log`), and Focus says it came back
 * (`commandsDoneAtom`) until the person dismisses that.
 */
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { activeRemoteAtom, useAgentService } from '@/plugin-api'
import { scopeOfItem } from '../shared/scopes'
import type { Item } from '../shared/rank'
import { commandsSettled, nextCommandCheck } from '../shared/threads'
import { commandPrompt } from './assistant'
import {
  commandsAtom,
  commandsDoneAtom,
  radarAtom,
  sessionWatchAtom,
  shownSessionAtom,
} from './state'
import { useSessionRows, useSessionsLoaded } from './threads'

/** The commands that came back kept at most, per vault. */
const DONE_KEPT = 20

/** Run a word about an item as a command, and stop one. */
export function useCommands(): {
  run: (item: Item, text: string) => Promise<boolean>
  stop: (id: string) => Promise<void>
} {
  const agent = useAgentService()
  const remote = useAtomValue(activeRemoteAtom)
  const radar = useAtomValue(radarAtom)
  const setCommands = useSetAtom(commandsAtom)
  const setWatch = useSetAtom(sessionWatchAtom)
  const [shown, setShown] = useAtom(shownSessionAtom)

  const run = async (item: Item, text: string): Promise<boolean> => {
    if (agent === null || remote === null || radar === null) return false
    const scope = scopeOfItem(radar, item.id)
    const kase = radar.cases.find((c) => !c.done && c.open.some((i) => i.id === item.id)) ?? null
    const res = await agent.begin({
      name: `Radar: ${item.title}`,
      prompt: commandPrompt(item, text, { scope, kase }),
    })
    if (!res.ok) {
      toast(`Could not run it: ${res.message}`)
      return false
    }
    setWatch(remote, (w) => ({ ...w, [res.session]: 'begun' }))
    setCommands(
      (c) => [
        ...c,
        { id: res.session, itemId: item.id, scope, text, since: new Date().toISOString() },
      ],
      remote,
    )
    return true
  }

  const stop = async (id: string): Promise<void> => {
    if (agent === null) return
    setCommands((c) => c.filter((x) => x.id !== id))
    if (shown === id) setShown(null)
    const res = await agent.stop({ session: id })
    if (!res.ok) toast(`Could not stop it: ${res.message}`)
  }

  return { run, stop }
}

/** Keep the commands in step with their sessions: note how far each got,
 *  and stop and forget one whose turn is over or whose session is gone (once
 *  the agent has listed the vault's sessions). Looked at again as a grace
 *  runs out, since an idle session says nothing more. One whose turn is
 *  over is noted as come back (`commandsDoneAtom`). Mounted once, in Radar's
 *  view. */
export function useCommandUpkeep(): void {
  const agent = useAgentService()
  const rows = useSessionRows()
  const loaded = useSessionsLoaded()
  const [commands, setCommands] = useAtom(commandsAtom)
  const [shown, setShown] = useAtom(shownSessionAtom)
  const remote = useAtomValue(activeRemoteAtom)
  const setDone = useSetAtom(commandsDoneAtom)
  // Bumped when a grace runs out, to look again.
  const [tick, setTick] = useState(0)
  // A stop in flight is not asked twice.
  const stopping = useRef(new Set<string>())

  useEffect(() => {
    if (agent === null || commands.length === 0) return
    const now = Date.now()
    const { seen, over, gone } = commandsSettled(commands, rows, { now, loaded })
    const done = new Set([...over, ...gone])
    const next = nextCommandCheck(commands, now)
    const timer = next === null ? null : setTimeout(() => setTick((t) => t + 1), next - now)
    if (Object.keys(seen).length > 0 || done.size > 0) {
      for (const session of over) {
        if (stopping.current.has(session)) continue
        stopping.current.add(session)
        void agent.stop({ session }).finally(() => stopping.current.delete(session))
      }
      // What ended its turn came back; what the agent lost track of did not.
      if (remote !== null && over.length > 0) {
        const at = new Date(now).toISOString()
        const back = commands
          .filter((c) => over.includes(c.id))
          .map((c) => ({
            session: c.id,
            ...(c.itemId === undefined ? {} : { itemId: c.itemId }),
            text: c.text,
            at,
          }))
        setDone((all) => ({
          ...all,
          [remote]: [...(all[remote] ?? []), ...back].slice(-DONE_KEPT),
        }))
      }
      setCommands((list) =>
        list
          .filter((c) => !done.has(c.id))
          .map((c) => (seen[c.id] === undefined ? c : { ...c, seen: seen[c.id] })),
      )
      if (shown !== null && done.has(shown)) setShown(null)
    }
    return () => {
      if (timer !== null) clearTimeout(timer)
    }
  }, [agent, rows, loaded, commands, shown, tick, remote, setCommands, setDone, setShown])
}
