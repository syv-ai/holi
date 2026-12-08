/**
 * Radar's capabilities (docs/features/radar.md): what the window and the
 * agent ask of it. The person's own verbs (list, add, done, snooze, drop,
 * pin) are at the UI door and the CLI's, so "what should I do next" and
 * "snooze the offer until Monday" work in any agent session. `verdict` and
 * `report` are the CLI's alone, and answer only Radar's own runs.
 *
 * No `electron` import: this loads under plain Node in the tests.
 */
import { readFile } from 'node:fs/promises'
import { tickCheckbox, vaultRelPath } from '@holi/shared'
import {
  cap,
  CapabilityError,
  flagParam,
  lockPath,
  noParams,
  optionalStringParam,
  paramsObject,
  stringParam,
  withFileLock,
  writeAtomic,
  type CapabilityContext,
  type CapabilityTable,
} from '../../../main/plugin-api'
import { casePathFor, newCaseText, type CaseView } from '../shared/cases'
import { chaseWho, mailMessageUrl } from '../shared/contact'
import { targetOf } from '../shared/log-place'
import { claudeNewUrl, claudeResumeUrl, sessionOf } from '../shared/progress'
import { CLOSE_NOTE_LIMIT, CLOSE_WHYS, type CloseWhy } from '../shared/done-log'
import { viewItems, type Item } from '../shared/rank'
import { addProject, PROJECTS_FILE, PROJECTS_TEMPLATE } from '../shared/projects'
import type { ItemDetails } from './details'
import { formatMinutes } from '../shared/review'
import { SOURCE_IDS, type FocusOutcome, type SourceId } from '../shared/signal'
import { snoozeUntil } from '../shared/snooze'
import type { CaseFiles } from './case-files'
import type { Keeper } from './case-keeper'
import type { Conversations } from './conversations'
import type { HeardHook } from './heard-hook'
import type { McpCollector } from './collectors/mcp'
import type { Radar, RadarPayload } from './radar'
import type { Curator } from './curator'
import { briefOf } from '../shared/brief'
import { DashRefusal, type DashProjectChoice, type DashTaskChoice } from './dash-launch'
import type { TaskDraft } from '../shared/task-note'
import type { TaskWriter } from './task-writer'
import type { Triage } from './triage'

export const RADAR_NAMESPACES = ['radar'] as const

export interface RadarCapabilityDeps {
  radar: Radar
  triage: Triage
  curator: Curator
  /** The case notes, and the run that keeps them current. */
  cases: CaseFiles
  keeper: Keeper
  mcp: McpCollector
  /** The reading of the person's conversations with coding agents. */
  conversations: Pick<Conversations, 'answer'>
  /** The Stop hook in the person's Claude Code settings that says at once
   *  which conversation moved. */
  hook: Pick<HeardHook, 'state' | 'set'>
  /** An item's Dash task (`dash-launch.ts`): started or opened, told
   *  something, archived on Done, restored when brought back. */
  dash: {
    choices(item: Item): Promise<{
      projects: DashProjectChoice[]
      suggested: string | null
      tasks: DashTaskChoice[]
    }>
    tasks(): Promise<DashTaskChoice[]>
    tell(taskId: string, text: string): Promise<void>
    start(
      item: Item,
      chosen?: string,
      prompt?: string,
    ): Promise<{ taskId: string; created: boolean }>
    archive(taskId: string): Promise<void>
    restore(itemId: string): Promise<void>
    open(taskId: string): Promise<void>
  }
  now(): number
  /** Make a task (`tasks.create`). */
  createTask(args: {
    title: string
    folder?: string
    description?: string
    extra: Record<string, unknown>
  }): Promise<{ path: string }>
  /** Make a task Radar adds, in a project (`add-task.ts`). */
  addTask(draft: TaskDraft, project: string | undefined): Promise<{ path: string }>
  /** Writes notes into tasks (`task-writer.ts`). */
  writer: TaskWriter
  /** An item's whole text, read from its source (`details.ts`). */
  details(item: Item): Promise<ItemDetails | null>
  /** The address in the person's mail that answers to a chase's `who`
   *  (`contact.ts`). */
  contact(who: string): Promise<{ name: string; email: string } | null>
  /** The Dash task a conversation is about, by its branch, or null. */
  conversationTask(session: string): Promise<string | null>
  /** Open a link the renderer may not (`claude:`, `message:`) in the
   *  system's app. */
  openLink(url: string): Promise<void>
  /** The RFC-822 Message-IDs of a mail thread's messages, oldest first
   *  (`google.messageIds`). */
  messageIds(thread: string): Promise<string[]>
  /** Complete a task file (`tasks.update` to the vault's done status). */
  completeTask(path: string): Promise<void>
  taskFolder(): Promise<string>
  discord: {
    hasToken(): Promise<boolean>
    setToken(token: string | null): Promise<void>
  }
}

const allItems = (p: RadarPayload): Item[] => viewItems(p.view)

/** The longest prompt a Dash task is started with. */
const MAX_PROMPT = 20_000

/** Whose turn a case is, in a word or two. */
function turnText(c: CaseView): string {
  if (c.done) return 'done'
  if (c.turn.on === 'me') return 'on you'
  if (c.turn.on === 'them') return `on ${c.turn.who ?? 'them'}`
  return 'unclear'
}

/** The cases, for the agent: whose turn, how far, why, and where. */
function casesText(cases: readonly CaseView[]): string[] {
  return cases.map(
    (c) =>
      `  ${turnText(c)}\t${c.title}${c.project === undefined ? '' : ` (${c.project})`}\t${c.progress.done}/${c.progress.total} done\t${c.turn.why}\t${c.path}`,
  )
}

/** The week, for the agent. */
function weekText(p: RadarPayload): string {
  const r = p.review
  const rows = r.week.map(
    (w) =>
      `  ${w.project}\t${formatMinutes(Math.max(w.attention, w.focus))} at work\t${formatMinutes(w.meetings)} in meetings`,
  )
  return [
    `this week: ${r.activeProjects} project${r.activeProjects === 1 ? '' : 's'}${p.projectLimit > 0 ? ` (your limit ${p.projectLimit})` : ''}, ${r.closedWeek} closed, ${formatMinutes(r.focusWeekMinutes)} in focus blocks`,
    ...rows,
    `today: ${r.closedToday} closed, ${r.switchesToday} switches between projects`,
  ].join('\n')
}

/** Who I owe and who owes me, for the agent. */
function peopleText(p: RadarPayload): string {
  return p.view.people
    .map((person) =>
      [
        person.name,
        ...person.owe.map((i) => `  you owe: ${i.title}\t${i.reason}\t${i.id}`),
        ...person.owed.map((i) => `  they owe: ${i.title}\t${i.reason}\t${i.id}`),
      ].join('\n'),
    )
    .join('\n')
}

const idParams = (raw: unknown): { id: string } => ({
  id: stringParam(paramsObject(raw), 'id').trim(),
})

/** One line per item, for the agent. */
const line = (i: Item): string =>
  [i.id, i.title, i.reason, i.url ?? i.path ?? ''].filter((x) => x !== '').join('\t')

function listText(p: RadarPayload): string {
  const { view } = p
  const band = (name: string, items: readonly Item[]) =>
    items.length === 0 ? [] : [name, ...items.map((i) => `  ${line(i)}`)]
  const stale = p.sources.filter((s) => s.state === 'stale' || s.state === 'failing')
  const focus =
    p.focus === null
      ? []
      : [
          `FOCUS: ${p.focus.title} until ${p.focus.until.slice(11, 16)} UTC${p.focus.over ? ' (over)' : ''}`,
        ]
  const today = p.today === null ? [] : band('TODAY (planned)', p.today)
  return [
    ...focus,
    ...today,
    ...(p.cases.some((c) => !c.done)
      ? ['CASES', ...casesText(p.cases.filter((c) => !c.done))]
      : []),
    ...band('NOW', view.now),
    ...band('NEXT', view.next),
    ...band('FOLLOW UP', view.followUps),
    ...band('WAITING ON OTHERS', view.waiting),
    ...band('BLOCKED (waits for another open item)', view.blocked),
    ...(p.proposals.length === 0
      ? []
      : [
          'SUGGESTED (needs the person’s yes, in the Radar window)',
          ...p.proposals.map((s) =>
            s.kind === 'close'
              ? `  close ${s.title}: ${s.reason}`
              : s.kind === 'case'
                ? `  case ${s.title}: ${s.reason}`
                : `  project ${s.name}: ${s.reason}`,
          ),
        ]),
    `later: ${view.later.length} · snoozed: ${view.snoozed} · not read by triage yet: ${view.unread} · triage could not read: ${view.unreadable}`,
    ...(stale.length === 0
      ? []
      : [
          `not current: ${stale.map((s) => `${s.label} (${s.health.error ?? 'stale'})`).join(', ')}`,
        ]),
  ].join('\n')
}

function sourceParam(raw: unknown): { source?: SourceId } {
  const source = optionalStringParam(paramsObject(raw), 'source')
  if (source === undefined) return {}
  if (!SOURCE_IDS.includes(source as SourceId)) {
    throw new CapabilityError('BAD_REQUEST', `no such source: ${source}`)
  }
  return { source: source as SourceId }
}

export function radarCapabilities(deps: RadarCapabilityDeps) {
  const today = (): string => new Date(deps.now()).toISOString().slice(0, 10)

  /** The item named, as Radar shows it now. */
  async function itemOf(id: string): Promise<Item> {
    const item = allItems(await deps.radar.payload()).find((i) => i.id === id)
    if (item === undefined) {
      throw new CapabilityError('NOT_FOUND', `no item ${id}`, 'List them with `holi radar list`.')
    }
    return item
  }

  /** Done, where the item lives: a task completed, a box ticked, a Dash
   *  task archived, anything else hidden until something new happens there. */
  async function doneItem(
    ctx: CapabilityContext,
    item: Item,
    reason?: string,
  ): Promise<RadarPayload> {
    const id = item.id
    if (
      (item.kind === 'task' || item.kind === 'follow-up') &&
      item.source === 'tasks' &&
      item.path !== undefined
    ) {
      await deps.completeTask(item.path)
      void deps.radar.sweep('tasks')
      return deps.radar.payload()
    }
    if (item.kind === 'checkbox' && item.path !== undefined) {
      const box = /#[0-9a-f]{8}:(\d+)$/.exec(item.id)
      const rel = vaultRelPath(item.path)
      const abs = await lockPath(ctx.root, rel)
      const ticked = await withFileLock(abs, async () => {
        const text = await readFile(abs, 'utf8')
        const next = tickCheckbox(text, { text: item.title, occurrence: Number(box?.[1] ?? 0) })
        if (next === null) return false
        await writeAtomic(ctx.root, rel, next)
        return true
      })
      if (!ticked) {
        throw new CapabilityError('CONFLICT', 'the checkbox changed in the note', 'Open the note.')
      }
      void deps.radar.sweep('notes')
      return deps.radar.payload()
    }
    const inDashToo = item.kind === 'dash-task' && item.source === 'dash'
    // Archived in Dash first: if Dash refuses, nothing is marked done.
    if (inDashToo) await inDash(() => deps.dash.archive(item.signalId.replace(/^dash:/, '')))
    const payload = await deps.radar.override(id, {
      kind: 'done',
      version: item.version,
      title: item.title,
      source: item.source,
      ...(reason === undefined ? {} : { reason }),
    })
    // Read Dash again after the close is recorded, so it stays the person's.
    if (inDashToo) void deps.radar.sweep('dash')
    return payload
  }

  /** Add a project to the projects file, keeping what the person wrote there. */
  async function writeProject(
    ctx: CapabilityContext,
    project: { name: string; repos: string[]; mail: string[]; keywords: string[] },
  ): Promise<void> {
    const rel = vaultRelPath(PROJECTS_FILE)
    const abs = await lockPath(ctx.root, rel)
    await withFileLock(abs, async () => {
      const text = await readFile(abs, 'utf8').catch(() => null)
      let next: string
      try {
        next = addProject(text, project)
      } catch (e) {
        throw new CapabilityError('CONFLICT', (e as Error).message, 'Open Radar/radar.yaml.')
      }
      await writeAtomic(ctx.root, rel, next)
    })
  }

  /** Something done in Dash, its refusal in words for the person. */
  /** A conversation where it lives: the Dash task it is linked to or that
   *  Dash has on its branch, else the Claude app on the session. */
  async function openConversation(
    session: string,
    linked: string | null,
  ): Promise<{ in: 'dash' | 'claude' }> {
    const task = linked ?? (await deps.conversationTask(session))
    if (task !== null) {
      await inDash(() => deps.dash.open(task))
      return { in: 'dash' }
    }
    await deps.openLink(claudeResumeUrl(session))
    return { in: 'claude' }
  }

  async function inDash<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run()
    } catch (e) {
      if (e instanceof DashRefusal) throw new CapabilityError('BAD_REQUEST', e.message)
      throw new CapabilityError('BAD_REQUEST', `Dash: ${(e as Error).message}`)
    }
  }

  const keyParams = (raw: unknown): { key: string } => ({
    key: stringParam(paramsObject(raw), 'key'),
  })

  async function proposalOf(key: string) {
    const proposal = (await deps.radar.payload()).proposals.find((p) => p.key === key)
    if (proposal === undefined) {
      throw new CapabilityError('NOT_FOUND', 'that suggestion no longer applies')
    }
    return proposal
  }

  return {
    'radar.state': cap({
      doors: ['ui'],
      params: noParams,
      run: () => deps.radar.payload(),
    }),

    'radar.sweep': cap({
      doors: ['ui'],
      params: sourceParam,
      run: async (_ctx, { source }) => {
        await deps.radar.sweep(source)
        return deps.radar.payload()
      },
    }),

    'radar.list': cap({
      doors: ['ui', 'cli'],
      cli: {
        args: [],
        summary: "the person's work, ranked: now, next, and what waits on others, each with its id",
      },
      params: noParams,
      run: () => deps.radar.payload(),
      text: listText,
    }),

    'radar.add': cap({
      doors: ['ui', 'cli'],
      cli: {
        args: ['title'],
        flags: ['urgent'],
        summary:
          'add something to do (a private task): --urgent, --due YYYY-MM-DD, --who name, --project name, --description text',
      },
      writes: true,
      params: (raw) => {
        const p = paramsObject(raw)
        const title = stringParam(p, 'title').trim()
        if (title === '') throw new CapabilityError('BAD_REQUEST', 'say what to do')
        const due = optionalStringParam(p, 'due')
        if (due !== undefined && !/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/.test(due)) {
          throw new CapabilityError('BAD_REQUEST', 'due is YYYY-MM-DD or YYYY-MM-DDTHH:MM')
        }
        const who = optionalStringParam(p, 'who')?.trim()
        const project = optionalStringParam(p, 'project')?.trim()
        const description = optionalStringParam(p, 'description')?.trim()
        return {
          title,
          urgent: flagParam(p, 'urgent'),
          ...(due === undefined ? {} : { due }),
          ...(who === undefined || who === '' ? {} : { who }),
          ...(project === undefined || project === '' ? {} : { project }),
          ...(description === undefined || description === '' ? {} : { description }),
        }
      },
      run: (_ctx, { project, ...draft }) => deps.addTask(draft, project),
      text: (r) => r.path,
    }),

    'radar.done': cap({
      doors: ['ui', 'cli'],
      cli: {
        args: ['id'],
        summary:
          'mark an item done: ticks a note checkbox, completes a task, else hides it until something new happens there; --why finished|not-mine|not-a-task|elsewhere|instead and --note text say why, for the record and the tidy-up',
      },
      writes: true,
      params: (raw) => {
        const p = paramsObject(raw)
        // Why, when Radar closes it itself (its Dash task archived).
        const reason = optionalStringParam(p, 'reason')?.trim().slice(0, 300)
        // What the person says as they close it (Close with a note).
        const why = optionalStringParam(p, 'why')
        if (why !== undefined && !(CLOSE_WHYS as readonly string[]).includes(why)) {
          throw new CapabilityError('BAD_REQUEST', `why is one of ${CLOSE_WHYS.join(', ')}`)
        }
        const note = optionalStringParam(p, 'note')?.trim().slice(0, CLOSE_NOTE_LIMIT)
        return {
          ...idParams(raw),
          ...(reason === undefined || reason === '' ? {} : { reason }),
          ...(why === undefined ? {} : { why: why as CloseWhy }),
          ...(note === undefined || note === '' ? {} : { note }),
        }
      },
      run: async (ctx, { id, reason, why, note }) => {
        const item = await itemOf(id)
        const closed = await doneItem(ctx, item, reason)
        if (why === undefined && note === undefined) return closed
        await deps.radar.noteClose(item, { why, note })
        return deps.radar.payload()
      },
      text: () => 'done',
    }),

    /** Whom to write to about a chase: the address its `who` answers to
     *  in the person's mail, or null when none does. */
    'radar.contact': cap({
      doors: ['ui'],
      params: idParams,
      run: async (_ctx, { id }) => {
        const who = chaseWho(await itemOf(id))
        if (who === null) return null
        const found = await deps.contact(who)
        return found === null ? null : { name: found.name, email: found.email }
      },
    }),

    /** A conversation's card back to the conversation, where it lives: its
     *  Dash task, opened in Dash, when there is one; else the Claude app on
     *  the session. Main opens either: the renderer's `openExternal` takes
     *  web pages and mail only. */
    'radar.conversation': cap({
      doors: ['ui'],
      params: idParams,
      run: async (_ctx, { id }): Promise<{ in: 'dash' | 'claude' }> => {
        const item = await itemOf(id)
        if (item.source !== 'chats') {
          throw new CapabilityError('NOT_FOUND', 'this item is not a conversation')
        }
        const linked =
          item.dash !== undefined && item.dash.state !== 'finished' ? item.dash.task : null
        return openConversation(sessionOf(item.signalId), linked)
      },
    }),

    /** Work sent to the Claude app: a new chat there with the prompt the
     *  person settled on written in, theirs to send. Main opens it, as the
     *  renderer's `openExternal` takes web pages and mail only. */
    'radar.inClaude': cap({
      doors: ['ui'],
      params: (raw) => ({ prompt: stringParam(paramsObject(raw), 'prompt').trim() }),
      run: async (_ctx, { prompt }): Promise<{ ok: true }> => {
        if (prompt === '') throw new CapabilityError('BAD_REQUEST', 'nothing to send')
        await deps.openLink(claudeNewUrl(prompt))
        return { ok: true }
      },
    }),

    /** A place only main opens (`shared/log-place.ts`), for an item or a
     *  line of a case's log: a mail thread in the system's Mail, a Dash task
     *  in Dash, a conversation where it lives. The renderer opens the rest
     *  itself. */
    'radar.reveal': cap({
      doors: ['ui'],
      params: (raw) => ({ href: stringParam(paramsObject(raw), 'href').trim() }),
      run: async (_ctx, { href }): Promise<{ in: 'dash' | 'claude' | 'mail' }> => {
        const target = targetOf(href)
        if (target?.kind === 'mail') {
          // The system's Mail finds a message by its Message-ID; the newest
          // one opens with its conversation.
          const newest = (await deps.messageIds(target.thread)).at(-1)
          if (newest === undefined) {
            throw new CapabilityError('NOT_FOUND', 'no message in it that Mail can find')
          }
          await deps.openLink(mailMessageUrl(newest))
          return { in: 'mail' }
        }
        if (target?.kind === 'dash') {
          await inDash(() => deps.dash.open(target.task))
          return { in: 'dash' }
        }
        if (target?.kind === 'conversation') return openConversation(target.session, null)
        throw new CapabilityError('BAD_REQUEST', `Radar opens no ${href} itself`)
      },
    }),

    'radar.snooze': cap({
      doors: ['ui', 'cli'],
      cli: {
        args: ['id', 'until'],
        summary: 'hide an item until: 3h, 2d, tomorrow, monday, next-week, or YYYY-MM-DD',
      },
      params: (raw) => {
        const p = paramsObject(raw)
        return { id: stringParam(p, 'id').trim(), until: stringParam(p, 'until') }
      },
      run: async (_ctx, { id, until }) => {
        const at = snoozeUntil(until, deps.now())
        if (at === null) {
          throw new CapabilityError('BAD_REQUEST', `not a time to come back: ${until}`)
        }
        await itemOf(id)
        return deps.radar.override(id, { kind: 'snooze', until: at })
      },
      text: () => 'snoozed',
    }),

    'radar.drop': cap({
      doors: ['ui', 'cli'],
      cli: { args: ['id'], summary: 'never show an item again, whatever happens there' },
      params: idParams,
      run: async (_ctx, { id }) => {
        await itemOf(id)
        return deps.radar.override(id, { kind: 'drop' })
      },
      text: () => 'dropped',
    }),

    'radar.pin': cap({
      doors: ['ui', 'cli'],
      cli: { args: ['id'], flags: ['off'], summary: 'put an item first in Now; --off unpins it' },
      params: (raw) => {
        const p = paramsObject(raw)
        return { id: stringParam(p, 'id').trim(), off: flagParam(p, 'off') }
      },
      run: async (_ctx, { id, off }) => {
        await itemOf(id)
        return deps.radar.override(id, { kind: 'pin', pinned: !off })
      },
      text: ({ view }) => (view.now.some((i) => i.pinned) ? 'pinned' : 'unpinned'),
    }),

    /** Undo what the person said about an item: the window's Undo. */
    'radar.restore': cap({
      doors: ['ui'],
      params: idParams,
      run: async (_ctx, { id }) => {
        // A Dash task Done archived comes back to Dash's list too.
        if (id.startsWith('dash:')) await inDash(() => deps.dash.restore(id))
        return deps.radar.override(id, { kind: 'restore' })
      },
    }),

    'radar.focus': cap({
      doors: ['ui', 'cli'],
      cli: {
        args: ['id?'],
        summary:
          'start a focus block on an item (or --title text); it runs --minutes, else until shortly before the next meeting',
      },
      params: (raw) => {
        const p = paramsObject(raw)
        const id = optionalStringParam(p, 'id')?.trim()
        const title = optionalStringParam(p, 'title')?.trim()
        const minutesRaw = p['minutes']
        const minutes =
          typeof minutesRaw === 'number'
            ? minutesRaw
            : minutesRaw === undefined
              ? undefined
              : Number(minutesRaw)
        if (minutes !== undefined && (!Number.isFinite(minutes) || minutes < 5 || minutes > 240)) {
          throw new CapabilityError('BAD_REQUEST', 'minutes is 5 to 240')
        }
        if ((id === undefined || id === '') && (title === undefined || title === '')) {
          throw new CapabilityError('BAD_REQUEST', 'name an item, or give the block a --title')
        }
        return {
          ...(id === undefined || id === '' ? {} : { id }),
          ...(title === undefined || title === '' ? {} : { title }),
          ...(minutes === undefined ? {} : { minutes: Math.round(minutes) }),
        }
      },
      run: async (_ctx, { id, title, minutes }) => {
        try {
          return await deps.radar.startFocus({
            ...(id === undefined ? {} : { itemId: id }),
            ...(title === undefined ? {} : { title }),
            ...(minutes === undefined ? {} : { minutes }),
          })
        } catch (e) {
          throw new CapabilityError('BAD_REQUEST', (e as Error).message)
        }
      },
      text: (p) =>
        p.focus === null ? 'no focus' : `focus on ${p.focus.title} until ${p.focus.until}`,
    }),

    /** How the block went: done (the item too), continue (more minutes),
     *  blocked (on whom: a follow-up is made), or stopped. */
    'radar.focusEnd': cap({
      doors: ['ui', 'cli'],
      cli: {
        args: ['outcome'],
        summary:
          'end the focus block: done, continue (--minutes), blocked (--who name), or stopped',
      },
      writes: true,
      params: (raw) => {
        const p = paramsObject(raw)
        const outcome = stringParam(p, 'outcome')
        if (!['done', 'continue', 'blocked', 'stopped'].includes(outcome)) {
          throw new CapabilityError('BAD_REQUEST', 'outcome is done, continue, blocked or stopped')
        }
        const who = optionalStringParam(p, 'who')?.trim()
        if (outcome === 'blocked' && (who === undefined || who === '')) {
          throw new CapabilityError('BAD_REQUEST', 'say who it waits on (--who)')
        }
        const minutesRaw = p['minutes']
        const minutes = minutesRaw === undefined ? undefined : Number(minutesRaw)
        return {
          outcome: outcome as FocusOutcome,
          ...(who === undefined || who === '' ? {} : { who }),
          ...(minutes === undefined || !Number.isFinite(minutes)
            ? {}
            : { minutes: Math.min(240, Math.max(5, Math.round(minutes))) }),
        }
      },
      run: async (ctx, { outcome, who, minutes }) => {
        const before = await deps.radar.payload()
        const focus = before.focus
        if (focus === null) throw new CapabilityError('BAD_REQUEST', 'no focus block is running')
        if (outcome === 'done' && focus.itemId !== undefined) {
          await itemOf(focus.itemId)
            .then((item) => doneItem(ctx, item))
            .catch(() => undefined)
        }
        if (outcome === 'blocked' && who !== undefined) {
          const folder = await deps.taskFolder()
          await deps.createTask({
            title: `Waiting on ${who}: ${focus.title}`,
            ...(folder === '' ? {} : { folder }),
            extra: { tags: ['radar', 'waiting'] },
          })
          void deps.radar.sweep('tasks')
        }
        return deps.radar.endFocus(outcome, minutes)
      },
      text: (p) => (p.focus === null ? 'focus ended' : `focus until ${p.focus.until}`),
    }),

    /** Today's plan: the items the person chose, in their order. */
    'radar.plan': cap({
      doors: ['ui', 'cli'],
      cli: { args: ['ids'], many: ['ids'], summary: "choose today's items, in order, by id" },
      params: (raw) => {
        const v = paramsObject(raw)['ids']
        const ids = (Array.isArray(v) ? v : [v]).filter(
          (x): x is string => typeof x === 'string' && x.trim() !== '',
        )
        return { ids: ids.map((x) => x.trim()) }
      },
      run: (_ctx, { ids }) => deps.radar.plan(ids),
      text: (p) => (p.today ?? []).map((i) => i.title).join('\n'),
    }),

    'radar.week': cap({
      doors: ['cli'],
      cli: {
        args: [],
        summary: 'where the week went: time per project, what closed, switches today',
      },
      params: noParams,
      run: () => deps.radar.payload(),
      text: weekText,
    }),

    'radar.people': cap({
      doors: ['cli'],
      cli: { args: [], summary: 'who you owe something, and who owes you, with item ids' },
      params: noParams,
      run: () => deps.radar.payload(),
      text: peopleText,
    }),

    /** The projects and people file, made from the template when missing;
     *  its path, for the window to open. */
    'radar.projects': cap({
      doors: ['ui'],
      writes: true,
      params: noParams,
      run: async (ctx) => {
        const rel = vaultRelPath(PROJECTS_FILE)
        const abs = await lockPath(ctx.root, rel)
        await withFileLock(abs, async () => {
          if ((await readFile(abs, 'utf8').catch(() => null)) === null) {
            await writeAtomic(ctx.root, rel, PROJECTS_TEMPLATE)
          }
        })
        return { path: PROJECTS_FILE }
      },
    }),

    /** The person said what an item waits for: the items named and no
     *  others, none for nothing, or with `auto` Radar's own reading again. */
    'radar.after': cap({
      doors: ['ui', 'cli'],
      cli: {
        args: ['id', 'on'],
        flags: ['auto'],
        summary:
          'say which item another waits for, by their ids; "" for none; --auto takes your word back',
      },
      params: (raw) => {
        const p = paramsObject(raw)
        const on = p['on']
        return {
          id: stringParam(p, 'id').trim(),
          on: Array.isArray(on)
            ? on.filter((v): v is string => typeof v === 'string').slice(0, 8)
            : typeof on === 'string' && on.trim() !== ''
              ? [on.trim()]
              : [],
          auto: flagParam(p, 'auto'),
        }
      },
      run: async (_ctx, { id, on, auto }) => {
        await itemOf(id)
        for (const other of on) await itemOf(other)
        if (on.includes(id)) {
          throw new CapabilityError('BAD_REQUEST', 'an item cannot wait for itself')
        }
        return deps.radar.after(id, auto ? null : on)
      },
      text: () => 'linked',
    }),

    /** The person moved an item to a project, or out of every one (''). */
    'radar.place': cap({
      doors: ['ui', 'cli'],
      cli: {
        args: ['id', 'project'],
        summary: 'move an item to another project, by its name in Radar/radar.yaml; "" for none',
      },
      params: (raw) => {
        const p = paramsObject(raw)
        return {
          id: stringParam(p, 'id').trim(),
          project: stringParam(p, 'project').trim().slice(0, 60),
        }
      },
      run: async (_ctx, { id, project }) => {
        await itemOf(id)
        return deps.radar.place(id, project)
      },
      text: () => 'moved',
    }),

    /** Ask the curator to tidy up now, whenever it last ran. */
    /** New project: written into the projects file, so it is a column on
     *  the board at once and places what it names from now on. */
    'radar.addProject': cap({
      doors: ['ui', 'cli'],
      cli: {
        args: ['name'],
        many: ['repos', 'mail', 'keywords'],
        summary:
          'add a project: --repos owner/name, --mail example.com, --keywords word (each repeatable)',
      },
      writes: true,
      params: (raw) => {
        const p = paramsObject(raw)
        const name = stringParam(p, 'name').trim()
        if (name === '') throw new CapabilityError('BAD_REQUEST', 'name the project')
        const list = (key: string): string[] => {
          const v = p[key]
          const all = Array.isArray(v) ? v : typeof v === 'string' ? [v] : []
          return all
            .flatMap((x) => (typeof x === 'string' ? x.split(',') : []))
            .map((x) => x.trim().toLowerCase())
            .filter((x) => x !== '')
        }
        return { name, repos: list('repos'), mail: list('mail'), keywords: list('keywords') }
      },
      run: async (ctx, project) => {
        const known = (await deps.radar.payload()).projectNames
        if (known.some((n) => n.toLowerCase() === project.name.toLowerCase())) {
          throw new CapabilityError('CONFLICT', `there is already a project called ${project.name}`)
        }
        await writeProject(ctx, project)
        return deps.radar.payload()
      },
      text: () => 'added',
    }),

    /** New task: an agent writes the person's note into a task in the project. */
    'radar.write': cap({
      doors: ['ui'],
      params: (raw) => {
        const p = paramsObject(raw)
        const note = stringParam(p, 'note').trim()
        if (note === '') throw new CapabilityError('BAD_REQUEST', 'say what needs doing')
        const project = optionalStringParam(p, 'project')?.trim()
        return { note, ...(project === undefined || project === '' ? {} : { project }) }
      },
      run: async (_ctx, { note, project }) => {
        await deps.writer.write(note.slice(0, 4_000), project)
        return deps.radar.payload()
      },
    }),

    'radar.task': cap({
      doors: ['cli'],
      cli: {
        args: ['json?'],
        summary: "the written task (Radar's own new-task run only)",
        stdin: 'json',
        job: 'session',
      },
      params: (raw) => {
        const p = paramsObject(raw)
        return { session: stringParam(p, 'session'), json: stringParam(p, 'json') }
      },
      run: (_ctx, { session, json }) => deps.writer.answer(session, json),
      text: ({ title, path }) => `added "${title}" (${path})`,
    }),

    /** Read again what triage gave up on, and start triage now. */
    'radar.retriage': cap({
      doors: ['ui', 'cli'],
      cli: { args: [], summary: 'have triage read again the messages it could not read' },
      params: noParams,
      run: async () => {
        await deps.triage.retry()
        return deps.radar.payload()
      },
      text: () => 'reading again',
    }),

    'radar.tidy': cap({
      doors: ['ui'],
      params: noParams,
      run: async () => {
        deps.curator.kick(true)
        return deps.radar.payload()
      },
    }),

    /** Yes to a suggestion: the item closed (where it lives, as Done), or
     *  the project written into the projects file. */
    'radar.accept': cap({
      doors: ['ui'],
      writes: true,
      params: keyParams,
      run: async (ctx, { key }) => {
        const p = await proposalOf(key)
        if (p.kind === 'close') {
          await doneItem(ctx, await itemOf(p.id), `Closed on Radar’s suggestion: ${p.reason}`)
        } else if (p.kind === 'case') {
          const path = casePathFor(p.title)
          await deps.cases.create(
            path,
            newCaseText({ ...p, today: new Date(deps.now()).toISOString().slice(0, 10) }),
          )
          // Its first ball, now rather than at the next sweep.
          deps.keeper.kick(path)
        } else {
          await writeProject(ctx, p)
        }
        return deps.radar.settle(key, false)
      },
    }),

    /** No to a suggestion: it is not made again. */
    'radar.decline': cap({
      doors: ['ui'],
      params: keyParams,
      run: (_ctx, { key }) => deps.radar.settle(key, true),
    }),

    /** Work on an item in Dash: its task opened, or one made for it, in the
     *  Dash project the person picked or the one it belongs in; or, with
     *  `task`, sent to a Dash task that is there already, which is told the
     *  person's words (else the brief) and becomes the item's, so two pieces
     *  of one job share one task and its context. */
    'radar.dash': cap({
      doors: ['ui', 'cli'],
      cli: {
        args: ['id'],
        summary:
          'work on an item in Dash: --task <dash task id> sends it to a task that is there (see `dashTasks`), else a new task starts, in --project <dash project id> when given; --prompt text is what the task is told, in place of the brief',
      },
      params: (raw) => {
        const p = paramsObject(raw)
        const project = optionalStringParam(p, 'project')?.trim()
        const task = optionalStringParam(p, 'task')?.trim()
        if (task !== undefined && task !== '' && project !== undefined && project !== '') {
          throw new CapabilityError('BAD_REQUEST', 'a task that is there has its project already')
        }
        // The person's own words for the task, in place of Radar's brief.
        const prompt = optionalStringParam(p, 'prompt')?.trim().slice(0, MAX_PROMPT)
        return {
          id: stringParam(p, 'id').trim(),
          ...(project === undefined || project === '' ? {} : { project }),
          ...(task === undefined || task === '' ? {} : { task }),
          ...(prompt === undefined || prompt === '' ? {} : { prompt }),
        }
      },
      run: async (_ctx, { id, project, task, prompt }) => {
        const item = await itemOf(id)
        if (task !== undefined) {
          const own = item.kind === 'dash-task' ? item.signalId.replace(/^dash:/, '') : null
          if (own !== null && own !== task) {
            throw new CapabilityError('BAD_REQUEST', 'this is a Dash task itself')
          }
          if (
            item.dash !== undefined &&
            item.dash.state !== 'finished' &&
            item.dash.task !== task
          ) {
            throw new CapabilityError(
              'CONFLICT',
              'a Dash task is on this already',
              'Close it from the item first, or answer that task.',
            )
          }
          await inDash(() => deps.dash.tell(task, prompt ?? briefOf(item)))
          if (own === null && item.dash?.task !== task) await deps.radar.linkDash(item.id, task)
          // Read Dash again, so the item shows what its task does now.
          void deps.radar.sweep('dash')
          return { taskId: task, created: false }
        }
        // One click on an item whose Dash task is still listed opens that
        // task; a project or prompt of the person's own starts another.
        const going = item.dash !== undefined && item.dash.state !== 'finished' ? item.dash : null
        if (going !== null && project === undefined && prompt === undefined) {
          await inDash(() => deps.dash.open(going.task))
          return { taskId: going.task, created: false }
        }
        const started = await inDash(() => deps.dash.start(item, project, prompt))
        if (started.created) await deps.radar.linkDash(item.id, started.taskId)
        return started
      },
      text: (r) => (r.created ? `started Dash task ${r.taskId}` : `in Dash task ${r.taskId}`),
    }),

    /** The tasks Dash has open, for the agent to send an item to one. */
    'radar.dashTasks': cap({
      doors: ['cli'],
      cli: {
        args: [],
        summary: 'the tasks Dash has open, each with its id, name, Dash project and state',
      },
      params: noParams,
      run: () => inDash(() => deps.dash.tasks()),
      text: (tasks) =>
        tasks.map((t) => [t.id, t.name, t.project ?? '', t.state].join('\t')).join('\n'),
    }),

    /** The item's Dash task closed, as its work went elsewhere: archived in
     *  Dash, where it can be restored, and no longer the item's, so the item
     *  stays open here (an item whose own task is archived is otherwise
     *  closed with it). A task another open item shares is only unlinked from
     *  this one, as it is still that item's. */
    'radar.closeDash': cap({
      doors: ['ui'],
      params: idParams,
      run: async (_ctx, { id }) => {
        const item = await itemOf(id)
        if (item.dash === undefined || item.dash.state === 'finished') {
          throw new CapabilityError('NOT_FOUND', 'no Dash task is on this')
        }
        const task = item.dash.task
        const shared = allItems(await deps.radar.payload()).some(
          (i) => i.id !== item.id && i.dash?.task === task && i.dash.state !== 'finished',
        )
        if (!shared) await inDash(() => deps.dash.archive(task))
        const payload = await deps.radar.unlinkDash(item.id)
        void deps.radar.sweep('dash')
        return payload
      },
    }),

    /** An item's whole text, for the person who opened it. */
    'radar.details': cap({
      doors: ['ui'],
      params: idParams,
      run: async (_ctx, { id }) => deps.details(await itemOf(id)),
    }),

    /** The Dash projects an item can start in, the one it belongs in first. */
    'radar.dashProjects': cap({
      doors: ['ui'],
      params: idParams,
      run: async (_ctx, { id }) => {
        const item = await itemOf(id)
        return inDash(() => deps.dash.choices(item))
      },
    }),

    'radar.cases': cap({
      doors: ['ui', 'cli'],
      cli: {
        args: [],
        summary:
          "the person's cases (larger work over weeks): whose turn each is, how far it is, why, and its file",
      },
      params: noParams,
      run: async () => (await deps.radar.payload()).cases,
      text: (cases) => (cases.length === 0 ? 'no cases yet' : casesText(cases).join('\n')),
    }),

    /** An item put in a case, or taken out of it. */
    'radar.caseItem': cap({
      doors: ['ui', 'cli'],
      cli: {
        args: ['path', 'id'],
        flags: ['remove'],
        summary:
          "put an item in a case, by the case's file and the item's id; --remove takes it out",
      },
      writes: true,
      params: (raw) => {
        const p = paramsObject(raw)
        return {
          path: stringParam(p, 'path'),
          id: stringParam(p, 'id').trim(),
          remove: flagParam(p, 'remove'),
        }
      },
      run: async (_ctx, { path, id, remove }) => {
        if (remove) {
          await deps.cases.edit(path, { remove: [id] })
        } else {
          const item = await itemOf(id)
          await deps.cases.edit(path, { add: [{ id: item.id, title: item.title }] })
        }
        deps.radar.changed()
        return deps.radar.payload()
      },
      text: () => 'changed',
    }),

    /** A step of what done means ticked, or not. */
    'radar.caseStep': cap({
      doors: ['ui'],
      writes: true,
      params: (raw) => {
        const p = paramsObject(raw)
        return {
          path: stringParam(p, 'path'),
          step: stringParam(p, 'step'),
          done: flagParam(p, 'done'),
        }
      },
      run: async (_ctx, { path, step, done }) => {
        await deps.cases.edit(path, done ? { tick: [step] } : { untick: [step] })
        deps.radar.changed()
        return deps.radar.payload()
      },
    }),

    /** A case marked done, or open again. */
    'radar.caseDone': cap({
      doors: ['ui', 'cli'],
      cli: {
        args: ['path'],
        flags: ['done'],
        summary: 'close a case by its file with --done; without it, open it again',
      },
      writes: true,
      params: (raw) => {
        const p = paramsObject(raw)
        return { path: stringParam(p, 'path'), done: flagParam(p, 'done') }
      },
      run: async (_ctx, { path, done }) => {
        await deps.cases.edit(path, {
          done,
          log: [{ date: today(), text: done ? 'Marked done.' : 'Opened again.' }],
        })
        deps.radar.changed()
        return deps.radar.payload()
      },
      text: () => 'changed',
    }),

    /** Have the keeper read one case now. */
    'radar.caseKeep': cap({
      doors: ['ui'],
      params: (raw) => ({ path: stringParam(paramsObject(raw), 'path') }),
      run: async (_ctx, { path }) => {
        deps.keeper.kick(path)
        return deps.radar.payload()
      },
    }),

    'radar.keep': cap({
      doors: ['cli'],
      cli: {
        args: ['json?'],
        summary: "the case keeper's answer (Radar's own case keeper run only)",
        stdin: 'json',
        job: 'session',
      },
      params: (raw) => {
        const p = paramsObject(raw)
        return { session: stringParam(p, 'session'), json: stringParam(p, 'json') }
      },
      run: (_ctx, { session, json }) => deps.keeper.answer(session, json),
      text: ({ kept }) => `updated ${kept} case${kept === 1 ? '' : 's'}`,
    }),

    'radar.curate': cap({
      doors: ['cli'],
      cli: {
        args: ['json?'],
        summary: "the tidy-up's answer (Radar's own tidy-up run only)",
        stdin: 'json',
        job: 'session',
      },
      params: (raw) => {
        const p = paramsObject(raw)
        return { session: stringParam(p, 'session'), json: stringParam(p, 'json') }
      },
      run: (_ctx, { session, json }) => deps.curator.answer(session, json),
      text: ({ assigned, suggested }) =>
        `placed ${assigned} item${assigned === 1 ? '' : 's'}; ${suggested} suggestion${suggested === 1 ? '' : 's'} for the person`,
    }),

    'radar.verdict': cap({
      doors: ['cli'],
      cli: {
        args: ['json?'],
        summary: "triage's answer for its batch (Radar's triage run only)",
        stdin: 'json',
        job: 'session',
      },
      params: (raw) => {
        const p = paramsObject(raw)
        return { session: stringParam(p, 'session'), json: stringParam(p, 'json') }
      },
      run: (_ctx, { session, json }) => deps.triage.verdict(session, json),
      text: ({ saved, left }) =>
        left === 0
          ? `saved ${saved}; the batch is done`
          : `saved ${saved}; ${left} still to answer`,
    }),

    'radar.progress': cap({
      doors: ['cli'],
      cli: {
        args: ['json?'],
        summary: "where conversations stand (Radar's own conversations run only)",
        stdin: 'json',
        job: 'session',
      },
      params: (raw) => {
        const p = paramsObject(raw)
        return { session: stringParam(p, 'session'), json: stringParam(p, 'json') }
      },
      run: (_ctx, { session, json }) => deps.conversations.answer(session, json),
      text: ({ saved, left }) =>
        left === 0
          ? `saved ${saved}; the batch is done`
          : `saved ${saved}; ${left} still to answer`,
    }),

    /** Whether the Stop hook is in the person's Claude Code settings. */
    'radar.hook': cap({
      doors: ['ui'],
      params: noParams,
      run: async () => ({ state: await deps.hook.state() }),
    }),

    /** Put the Stop hook into the person's Claude Code settings, or take it
     *  out: everything else in the file stays as it is. */
    'radar.setHook': cap({
      doors: ['ui'],
      params: (raw) => ({ on: flagParam(paramsObject(raw), 'on') }),
      run: async (_ctx, { on }) => {
        try {
          return { state: await deps.hook.set(on) }
        } catch (e) {
          throw new CapabilityError('BAD_REQUEST', (e as Error).message)
        }
      },
    }),

    'radar.report': cap({
      doors: ['cli'],
      cli: {
        args: ['json?'],
        summary: "what the connected tools hold (Radar's connected-tools run only)",
        stdin: 'json',
        job: 'session',
      },
      params: (raw) => {
        const p = paramsObject(raw)
        return { session: stringParam(p, 'session'), json: stringParam(p, 'json') }
      },
      run: async (_ctx, { session, json }) => deps.mcp.report(session, json, deps.now()),
      text: ({ items }) => `reported ${items} item${items === 1 ? '' : 's'}`,
    }),

    'radar.discordStatus': cap({
      doors: ['ui'],
      params: noParams,
      run: async () => ({ hasToken: await deps.discord.hasToken() }),
    }),

    /** The bot's token, kept encrypted on this machine; null forgets it. */
    'radar.setDiscordToken': cap({
      doors: ['ui'],
      params: (raw) => {
        const token = paramsObject(raw)['token']
        if (token !== null && typeof token !== 'string') {
          throw new CapabilityError('BAD_REQUEST', 'token must be text or null')
        }
        return { token: token === null ? null : token.trim() || null }
      },
      run: async (_ctx, { token }) => {
        await deps.discord.setToken(token)
        void deps.radar.sweep('discord')
        return { hasToken: token !== null }
      },
    }),
  } satisfies CapabilityTable
}

export type RadarCapabilities = ReturnType<typeof radarCapabilities>
