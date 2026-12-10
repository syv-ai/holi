/**
 * A task's workflow step, acted on from Focus (docs/features/radar.md,
 * Focus and Workflows): doing the step's one action, and steering the step
 * or the workflow by hand. Going to the step's place is `use-send.ts`'s.
 *
 * - The action (`useStepAction`): "Mark tested" and "Mark done" (on a
 *   step of the person's own) are the person's own steps (`radar.step` with
 *   `tested` or `done`), said with Undo; "Done", offered when nothing
 *   follows the step, is the ordinary close (`radar.done`), said with Undo
 *   too; the rest (open the pull
 *   request, merge, start the review or review it again, request a review)
 *   are main's to do (`radar.act`, told which action and step the click
 *   meant, so main does nothing when the step moved since), and a page it
 *   needs main opens itself. One click at a time per task: another while one
 *   is under way does nothing.
 * - Steering (`useSteer`): any step of the task's path by name, forwards
 *   or back, or the next or the one before (the chat's slash commands);
 *   another workflow; one step skipped or brought back, a step of the
 *   person's own added before the current one or taken out; Radar's guessed
 *   workflow confirmed or changed. Each the person's own change, said with
 *   Undo, one at a time per task. The step it lands on is marked seen, so it
 *   does not come back as a return.
 */
import { useAtomValue, useSetAtom, type ExtractAtomValue } from 'jotai'
import { useRef } from 'react'
import { toast } from 'sonner'
import { activeRemoteAtom } from '@/plugin-api'
import { viewItems, type Item } from '../../shared/rank'
import {
  isExtraStep,
  type AnyStepId,
  type ExtraStepId,
  type StepAction,
  type StepId,
  type WorkflowId,
} from '../../shared/workflow'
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
  'done-step': 'Marked done',
  close: 'Done',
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
      // Nothing follows the step: the ordinary close, said with Undo.
      if (action.id === 'close') {
        settle(
          await radarCap.done(remote, { id: item.id, by: 'you', scope: placeOf(item.id) }),
          item.id,
        )
        void undoToast(DID.close, item.id, item.title)
        return
      }
      if (action.id === 'tested' || action.id === 'done-step') {
        const by = { by: 'you' as const, scope: placeOf(item.id) }
        settle(
          await radarCap.step(
            remote,
            action.id === 'tested'
              ? { id: item.id, tested: true, ...by }
              : { id: item.id, done: true, ...by },
          ),
          item.id,
        )
        void undoToast(DID[action.id], item.id, item.title)
        return
      }
      // A step of the person's own has no action but Mark done.
      const step = flow.step
      if (isExtraStep(step)) return
      const done = await radarCap.act(remote, {
        id: item.id,
        action: action.id,
        step,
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
export type Steer =
  | { to: 'next' | 'back' }
  | { to: 'step'; step: AnyStepId; title: string }
  /** Another workflow; `guess` when it answers Radar's guess. */
  | { to: 'workflow'; workflow: WorkflowId; title: string; guess?: true }
  | { to: 'skip' | 'unskip'; step: StepId; title: string }
  | { to: 'add'; title: string }
  | { to: 'remove'; step: ExtraStepId; title: string }

/** What a change to the step did, said with Undo. */
function said(steer: Steer): string {
  switch (steer.to) {
    case 'next':
      return 'On to the next step'
    case 'back':
      return 'Back a step'
    case 'step':
      return `At ${steer.title}`
    case 'workflow':
      if (steer.guess === true) {
        return steer.workflow === 'plain' ? 'Not code work' : 'Code work, as Radar guessed'
      }
      return `Now ${steer.title}`
    case 'skip':
      return `Skipping ${steer.title}`
    case 'unskip':
      return `${steer.title} is back`
    case 'add':
      return `Added ${steer.title}`
    case 'remove':
      return `Took out ${steer.title}`
  }
}

/** What `radar.step` is asked for a change to the step. */
function stepParams(steer: Exclude<Steer, { to: 'workflow' }>) {
  switch (steer.to) {
    case 'next':
    case 'back':
      return { to: steer.to }
    case 'step':
      return { to: steer.step }
    case 'skip':
      return { skip: steer.step }
    case 'unskip':
      return { unskip: steer.step }
    case 'add':
      return { add: steer.title }
    case 'remove':
      return { remove: steer.step }
  }
}

/** The tasks a change to the step or path is under way for, whichever part
 *  asked it (the step menu, the card's menu, the guess line, the add-step
 *  dialog, the chat's slash command): one guard per task, shared by all of them. */
const steering = new Set<string>()

/** Steer an item's step or workflow by hand, said with Undo; true when it
 *  went through. One change at a time per task, from anywhere: another
 *  while one is under way does nothing. */
export function useSteer(): (item: Item, steer: Steer) => Promise<boolean> {
  const remote = useAtomValue(activeRemoteAtom)
  const settle = useSettle()
  const undoToast = useUndoToast()
  const { placeOf } = useScope()
  return async (item, steer) => {
    if (remote === null || steering.has(item.id)) return false
    steering.add(item.id)
    const by = { by: 'you' as const, scope: placeOf(item.id) }
    try {
      settle(
        steer.to === 'workflow'
          ? await radarCap.workflow(remote, { id: item.id, workflow: steer.workflow, ...by })
          : await radarCap.step(remote, { id: item.id, ...stepParams(steer), ...by }),
        item.id,
      )
      void undoToast(said(steer), item.id, item.title)
      return true
    } catch (e) {
      toast(`Could not do that: ${message(e)}`)
      return false
    } finally {
      steering.delete(item.id)
    }
  }
}
