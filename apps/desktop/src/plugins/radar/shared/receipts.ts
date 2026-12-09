/**
 * What Radar's chat and Focus share (docs/features/radar.md, Receipts):
 * the scope a conversation or a question belongs to, a receipt for each
 * change Radar made, and a question Radar asked the person; and how a change
 * is undone: what the item was in Radar's state before it, put back exactly.
 * Pure; main keeps the log in the state file.
 */
import type { CaseChange } from './cases'
import type { Closed, Correction, Override, RadarState } from './signal'
import type { WorkflowState } from './workflow'

/** Everything, one project (by name) or one case (by its id). */
export type ScopeId = 'all' | `project:${string}` | `case:${string}`

/** One change Radar made, as the person can read it back and undo it. */
export interface Receipt {
  id: string
  at: string
  /** Who asked for it: the person, a chat acting on their word, or Radar
   *  itself (work it saw merged, closed). */
  by: 'you' | 'chat' | 'radar'
  /** The capability's verb: `snooze`, `done`, `link`, `add`, `correct`, ... */
  verb: string
  /** What happened, in words: "Snoozed 'Reply to Simon' until Monday". */
  text: string
  itemId?: string
  scope?: ScopeId
  undoable: boolean
  undone?: boolean
  /** Why it cannot be undone yet, though it could be: a later change to the
   *  same item or file, still standing, that undoing this one would revert
   *  ("Undo the later change first: …"). Only on a receipt read back. */
  blockedBy?: string
}

/** A question Radar (or a chat in Radar) asked the person, open until
 *  answered. */
export interface Ask {
  id: string
  at: string
  scope: ScopeId
  question: string
  itemId?: string
}

/** Why an item waits on somebody or something, and since when. Every item in
 *  the view's `waiting` band carries one (`Item.waitingOn`): the band stays a
 *  list of items, each saying its own reason. */
export interface WaitingOn {
  reason: string
  since: string
}

/** What one item was in Radar's own state: put back as it was, every part,
 *  whatever changed it since. A part the item had none of is left out. */
export interface ItemPrint {
  id: string
  override?: Override
  /** Its closes in the month's list. */
  closed: Closed[]
  linked?: string[]
  placed?: string
  correction?: Correction
  /** Its workflow step, kept only by a change to it (`radar.step`,
   *  `radar.workflow`): null when it had none. Another change's undo leaves
   *  the step where evidence has moved it since. */
  workflow?: WorkflowState | null
}

/** What else a change did, outside the state file, and how it is taken
 *  back, each only while the file is as Radar left it: a task's status set
 *  again (while it is still the status Radar `set`), a note's checkbox
 *  unticked (line `line` put back to `was` while the note hashes to `hash`),
 *  a task made removed (while it hashes to `hash`), a Dash task restored
 *  (the item's own, or `task`, the one linked to it) or archived again, a case edited back. A checkbox kept with the whole note
 *  `before` and `after` is the older form, still undone. */
export type FileUndo =
  | { kind: 'task-status'; path: string; status: string; set?: string }
  | { kind: 'checkbox'; path: string; hash: string; line: number; was: string }
  | { kind: 'checkbox'; path: string; before: string; after: string }
  | { kind: 'task-added'; path: string; hash?: string }
  | { kind: 'dash-restore'; itemId: string; task?: string }
  | { kind: 'dash-archive'; itemId: string }
  | { kind: 'case'; path: string; change: CaseChange }

/** A receipt as the log keeps it, with how to undo it. */
export interface Action extends Receipt {
  print?: ItemPrint
  file?: FileUndo
}

/** How many actions the log keeps. */
export const ACTIONS_KEPT = 200

export function printOf(
  state: RadarState,
  id: string,
  keep: { workflow?: boolean } = {},
): ItemPrint {
  const override = state.overrides[id]
  const linked = state.linked[id]
  const placed = state.placed[id]
  const correction = state.corrections[id]
  return {
    id,
    closed: state.closed.filter((c) => c.id === id),
    ...(override === undefined ? {} : { override }),
    ...(linked === undefined ? {} : { linked }),
    ...(placed === undefined ? {} : { placed }),
    ...(correction === undefined ? {} : { correction }),
    ...(keep.workflow === true ? { workflow: state.workflows[id] ?? null } : {}),
  }
}

/** The workflow put back as it was, but with everything Radar started
 *  since still marked started: an undo never sends a review twice. */
function restoreWorkflow(
  workflows: Record<string, WorkflowState>,
  id: string,
  was: WorkflowState | null,
): Record<string, WorkflowState> {
  const { [id]: now, ...rest } = workflows
  if (was === null) return rest
  const started = { ...was.started, ...now?.started }
  return {
    ...rest,
    [id]: { ...was, ...(Object.keys(started).length === 0 ? {} : { started }) },
  }
}

/** `state` with one record set to `value`, or without it for none. */
function setOrDrop<T>(record: Record<string, T>, id: string, value: T | undefined) {
  const { [id]: _old, ...rest } = record
  return value === undefined ? rest : { ...rest, [id]: value }
}

/** The state with the item put back as `print` says it was. */
export function restorePrint(state: RadarState, print: ItemPrint): RadarState {
  const { id } = print
  return {
    ...state,
    overrides: setOrDrop(state.overrides, id, print.override),
    linked: setOrDrop(state.linked, id, print.linked),
    placed: setOrDrop(state.placed, id, print.placed),
    corrections: setOrDrop(state.corrections, id, print.correction),
    closed: [...state.closed.filter((c) => c.id !== id), ...print.closed],
    ...(print.workflow === undefined
      ? {}
      : { workflows: restoreWorkflow(state.workflows, id, print.workflow) }),
  }
}

/** A receipt as the window and the agent read it: no undo details. */
export const receiptOf = ({ print: _p, file: _f, ...receipt }: Action): Receipt => receipt

/** What an action touched: its item, and the file it changed. */
function touched(action: Action): string[] {
  const file = action.file
  return [
    ...(action.itemId === undefined ? [] : [`item:${action.itemId}`]),
    ...(file === undefined || !('path' in file) ? [] : [`file:${file.path}`]),
    ...(file === undefined || !('itemId' in file) ? [] : [`item:${file.itemId}`]),
  ]
}

/**
 * The later change that has to be undone before `id` can be: undoing an
 * older action puts its item back as it was before it, which would revert
 * whatever a later one did to the same item or file. Only a later action
 * that is itself undoable and not undone blocks; the newest of them is
 * named, the one to take back first. Undefined when nothing blocks.
 */
export function blockerOf(actions: readonly Action[], id: string): Action | undefined {
  const at = actions.findIndex((a) => a.id === id)
  if (at < 0) return undefined
  const mine = new Set(touched(actions[at]!))
  if (mine.size === 0) return undefined
  for (let i = actions.length - 1; i > at; i--) {
    const later = actions[i]!
    if (later.undone === true || !later.undoable) continue
    if (touched(later).some((t) => mine.has(t))) return later
  }
  return undefined
}

/** The words for a receipt whose undo waits on a later change. */
export const blockedText = (later: Receipt): string => `Undo the later change first: ${later.text}`

/** Every receipt of the log as it reads back, newest first, the `limit`
 *  newest, each saying when a later change blocks its undo. */
export function receiptsOf(actions: readonly Action[], limit: number): Receipt[] {
  return actions
    .slice(-limit)
    .reverse()
    .map((a) => {
      const receipt = receiptOf(a)
      if (!a.undoable || a.undone === true) return receipt
      const later = blockerOf(actions, a.id)
      return later === undefined ? receipt : { ...receipt, blockedBy: blockedText(later) }
    })
}

/** Whether a string names a scope. */
export function isScopeId(s: string): s is ScopeId {
  return s === 'all' || /^(project|case):.+/.test(s)
}
