/**
 * Starting work on an item (docs/features/radar.md, Work on it): a Holi
 * agent session, a Dash task or a new chat in the Claude app, told the
 * prompt the person settled on, and the Dash projects to choose from; and
 * the item's Dash task closed when its work went elsewhere.
 */
import { useAtomValue, useSetAtom } from 'jotai'
import { useState } from 'react'
import { toast } from 'sonner'
import { activeRemoteAtom, useAgentService } from '@/plugin-api'
import { briefOf } from '../shared/brief'
import type { Item as RadarItem } from '../shared/rank'
import { radarCap } from './radar-cap'
import { message, radarAtom } from './state'

/** Start a Holi agent session on an item, brought forward: told `prompt`
 *  when the person wrote one, else Radar's brief. Null without the agent. */
export function useStartAgent(): ((item: RadarItem, prompt?: string) => Promise<boolean>) | null {
  const agent = useAgentService()
  if (agent === null) return null
  return async (item, prompt) => {
    const res = await agent.start({
      name: item.title.slice(0, 60),
      prompt: prompt ?? briefOf(item),
    })
    if (!res.ok) toast(`Could not start the agent: ${res.message ?? 'unknown'}`)
    return res.ok
  }
}

/** Start or open the item's Dash task; Dash comes to the front. Told
 *  `prompt` when the person wrote one, else Radar's brief. With `task`, the
 *  item goes to that Dash task instead, which is told it and stays where
 *  it is. */
export function useStartDash(): (
  item: RadarItem,
  to?: { project?: string; prompt?: string; task?: string },
) => Promise<boolean> {
  const remote = useAtomValue(activeRemoteAtom)
  return async (item, to = {}) => {
    if (remote === null) return false
    try {
      const { created } = await radarCap.dash(remote, { id: item.id, ...to })
      toast(
        to.task !== undefined
          ? 'Sent to the Dash task'
          : created
            ? 'Started in Dash'
            : 'Opened in Dash',
        { description: item.title },
      )
      return true
    } catch (e) {
      toast(`Dash could not take it: ${message(e)}`)
      return false
    }
  }
}

/** Send an item to the Claude app: a new chat there with `prompt` written
 *  in, which the person sends. */
export function useSendToClaude(): (item: RadarItem, prompt: string) => Promise<boolean> {
  const remote = useAtomValue(activeRemoteAtom)
  return async (item, prompt) => {
    if (remote === null) return false
    try {
      await radarCap.inClaude(remote, { prompt })
      toast('Opened in the Claude app', { description: item.title })
      return true
    } catch (e) {
      toast(`The Claude app could not take it: ${message(e)}`)
      return false
    }
  }
}

/** Close the item's Dash task, as its work went elsewhere: archived in
 *  Dash, the item left open here. */
export function useCloseDash(): (item: RadarItem) => Promise<void> {
  const remote = useAtomValue(activeRemoteAtom)
  const setRadar = useSetAtom(radarAtom)
  return async (item) => {
    if (remote === null) return
    try {
      setRadar(await radarCap.closeDash(remote, { id: item.id }))
      toast('Closed its Dash task', { description: 'Archived in Dash, where it can be restored.' })
    } catch (e) {
      toast(`Its Dash task stayed open: ${message(e)}`)
    }
  }
}

export type DashChoices =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | {
      kind: 'ready'
      projects: { id: string; name: string }[]
      suggested: string | null
      /** The tasks Dash has open, which the item can go to instead. */
      tasks: { id: string; name: string; project?: string }[]
    }

/** Dash's projects for the item, asked for when wanted. */
export function useDashChoices(item: RadarItem): [DashChoices, () => Promise<DashChoices>] {
  const remote = useAtomValue(activeRemoteAtom)
  const [choices, setChoices] = useState<DashChoices>({ kind: 'loading' })
  const load = async (): Promise<DashChoices> => {
    if (remote === null) return choices
    setChoices({ kind: 'loading' })
    const next: DashChoices = await radarCap.dashProjects(remote, { id: item.id }).then(
      (c): DashChoices => ({ kind: 'ready', ...c }),
      (e: unknown): DashChoices => ({ kind: 'error', message: message(e) }),
    )
    setChoices(next)
    return next
  }
  return [choices, load]
}
