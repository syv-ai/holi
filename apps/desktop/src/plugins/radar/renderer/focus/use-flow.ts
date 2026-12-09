/**
 * A task's workflow step, acted on from Focus (docs/features/radar.md,
 * Focus and Workflows): doing the step's one action, and steering the step
 * or the workflow by hand. Going to the step's place is `use-send.ts`'s.
 *
 * - The action (`useStepAction`): "Mark tested" is the person's own step
 *   (`radar.step` with `tested`), said with Undo; the rest (open the pull
 *   request, merge, start the review or review it again, request a review)
 *   are main's to do (`radar.act`, told which action and step the click
 *   meant, so main does nothing when the step moved since), and a page it
 *   needs main opens itself. One click at a time per task: another while one
 *   is under way does nothing.
 * - Steering (`useSteer`): the next step, the one before, a step by name,
 *   another workflow; each the person's own change, said with Undo. The
 *   step it lands on is marked seen, so it does not come back as a return.
 */
import { useAtomValue, useSetAtom, type ExtractAtomValue } from 'jotai'
import { useRef } from 'react'
import { toast } from 'sonner'
import { activeRemoteAtom } from '@/plugin-api'
import { viewItems, type Item } from '../../shared/rank'
import type { StepAction, StepId, WorkflowId } from '../../shared/workflow'
import { radarCap } from '../radar-cap'
import { refusalToast } from '../refusal-toast'
import { message, radarAtom } from '../state'
import { useUndoToast } from '../undo-toast'
import { useScope } from '../use-scope'
import { useSeenSteps } from './state'

/** What an action did, said once it is done. */
const DID: Readonly<Record<StepAction['id'], string>> = {
  'open-pr': 'Its Dash task opens the pull request',
  merge: 'Merged',
  tested: 'Marked tested',
  'start-review': 'The review runs',
  'review-again': 'The review runs again',
  'start-preview': 'The preview is starting',
  'request-review': 'Opened the pull request to ask for a review',
}

/** The window's payload, as main sends it. */
type RadarPayload = NonNullable<ExtractAtomValue<typeof radarAtom>>

/** Mark the item seen at the step it is at in `payload`, then show it: what
 *  the person did themselves is no return. */
function useSettle(): (payload: RadarPayload, itemId: string) => void {
  const setRadar = useSetAtom(radarAtom)
  const { see } = useSeenSteps()
  return (payload, itemId) => {
    see(viewItems(payload.view).filter((i) => i.id === itemId))
    setRadar(payload)
  }
}

/** Do the item's step's action, once per click: a click while the last
 *  one for the same task is under way does nothing. */
export function useStepAction(): (item: Item) => Promise<void> {
  const remote = useAtomValue(activeRemoteAtom)
  const settle = useSettle()
  const undoToast = useUndoToast()
  const { placeOf } = useScope()
  const pending = useRef(new Set<string>())
  return async (item) => {
    const flow = item.flow
    const action = flow?.action ?? null
    if (remote === null || flow === undefined || action === null) return
    if (pending.current.has(item.id)) return
    pending.current.add(item.id)
    try {
      if (action.id === 'tested') {
        const by = { by: 'you' as const, scope: placeOf(item.id) }
        settle(
          await radarCap.step(remote, { id: item.id, to: 'next', tested: true, ...by }),
          item.id,
        )
        void undoToast(DID.tested, item.id, item.title)
        return
      }
      const done = await radarCap.act(remote, {
        id: item.id,
        action: action.id,
        step: flow.step,
        by: 'you',
        scope: placeOf(item.id),
      })
      if (!done.ok) {
        toast(`Could not do that: ${action.label}`, { description: item.title })
        return
      }
      settle(await radarCap.state(remote), item.id)
      toast(DID[action.id], { description: item.title })
    } catch (e) {
      refusalToast(`Could not do that: ${action.label}`, e, item.title)
    } finally {
      pending.current.delete(item.id)
    }
  }
}

/** Where the person can steer an item's step. */
type Steer =
  | { to: 'next' | 'back' }
  | { to: 'step'; step: StepId; title: string }
  | { to: 'workflow'; workflow: WorkflowId; title: string }

const STEERED: Readonly<Record<'next' | 'back', string>> = {
  next: 'On to the next step',
  back: 'Back a step',
}

/** Steer an item's step or workflow by hand, said with Undo. */
export function useSteer(): (item: Item, steer: Steer) => Promise<void> {
  const remote = useAtomValue(activeRemoteAtom)
  const settle = useSettle()
  const undoToast = useUndoToast()
  const { placeOf } = useScope()
  return async (item, steer) => {
    if (remote === null) return
    const by = { by: 'you' as const, scope: placeOf(item.id) }
    try {
      if (steer.to === 'workflow') {
        settle(
          await radarCap.workflow(remote, { id: item.id, workflow: steer.workflow, ...by }),
          item.id,
        )
        void undoToast(`Now ${steer.title}`, item.id, item.title)
        return
      }
      const to = steer.to === 'step' ? steer.step : steer.to
      settle(await radarCap.step(remote, { id: item.id, to, ...by }), item.id)
      void undoToast(
        steer.to === 'step' ? `At ${steer.title}` : STEERED[steer.to],
        item.id,
        item.title,
      )
    } catch (e) {
      toast(`Could not do that: ${message(e)}`)
    }
  }
}
