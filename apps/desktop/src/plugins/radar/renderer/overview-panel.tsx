/**
 * The Overview tab (docs/features/radar.md, What the person touches): Ask
 * Radar, New task and New project, the focus block while one runs, the source strip and
 * the curator's suggestions, then either the projects, most pressing first,
 * each with its cases, or the cases and every item by priority (Now, Next,
 * Follow up, Waiting on others, Later). Later, what triage set aside and what closed this week are counted
 * and opened on demand.
 */
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { ChevronRight, FolderPlus, Plus, Radar } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { activeRemoteAtom } from '@/plugin-api'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { ItemGroup } from '@/components/ui/item'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { EmptyState } from '@/composites/empty-state'
import { SectionLabel } from '@/composites/section-label'
import type { RadarPayload } from '../main/radar'
import { broughtBack } from '../shared/merge'
import type { Item, SetAside } from '../shared/rank'
import { SOURCE_LABELS, type Closed } from '../shared/signal'
import { AskRadar } from './ask-radar'
import { CaseCard } from './case-card'
import { CaseSheet } from './case-sheet'
import { useOpenItem } from './open-item'
import { FocusBlock } from './focus-block'
import { DoneNoteDialog } from './done-note-dialog'
import { ItemSheet } from './item-sheet'
import { StartDialog } from './start-dialog'
import { NewProjectDialog } from './new-project-dialog'
import { NewTaskDialog } from './new-task-dialog'
import { radarCap } from './radar-cap'
import { ProjectsBoard } from './projects-board'
import { RadarRow } from './radar-row'
import { SourceStrip } from './source-strip'
import { WritingCard } from './writing-card'
import {
  message,
  newProjectAtom,
  newTaskAtom,
  overviewGroupAtom,
  projectChoices,
  radarAtom,
  type OverviewGroup,
} from './state'
import { Suggestions } from './suggestions'

function Band({
  title,
  items,
}: {
  title: string
  items: readonly Item[]
}): React.JSX.Element | null {
  if (items.length === 0) return null
  return (
    <section className="flex flex-col gap-1" aria-label={title}>
      <SectionLabel>
        {title} <span className="tabular-nums">{items.length}</span>
      </SectionLabel>
      <ItemGroup role="list">
        {items.map((i) => (
          <RadarRow key={i.id} item={i} />
        ))}
      </ItemGroup>
    </section>
  )
}

/** A band that is counted until it is opened. */
function Folded({
  title,
  count,
  children,
}: {
  title: string
  count: number
  children: React.ReactNode
}): React.JSX.Element | null {
  const [open, setOpen] = useState(false)
  if (count === 0) return null
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger asChild>
        <Button variant="text" size="row">
          <ChevronRight aria-hidden className={open ? 'rotate-90' : undefined} />
          {title}
          <span className="tabular-nums text-muted-foreground">{count}</span>
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>{children}</CollapsibleContent>
    </Collapsible>
  )
}

function SetAsideRow({ item }: { item: SetAside }): React.JSX.Element {
  const where = useOpenItem()({ ...item, signalId: item.id })
  return (
    <li className="flex min-w-0 items-center gap-2 px-3 py-1 text-xs text-muted-foreground">
      <span className="shrink-0">{SOURCE_LABELS[item.source]}</span>
      {where === null ? (
        <span className="truncate text-foreground">{item.title}</span>
      ) : (
        <Button variant="link" size="inline" className="min-w-0" onClick={where.open}>
          <span className="truncate">{item.title}</span>
        </Button>
      )}
      <span className="shrink-0">{item.reason}</span>
    </li>
  )
}

/** One closed item: why, when, and Restore when the person closed it. */
function ClosedRow({ item }: { item: Closed }): React.JSX.Element {
  const remote = useAtomValue(activeRemoteAtom)
  const setRadar = useSetAtom(radarAtom)
  const restore = async () => {
    if (remote === null) return
    try {
      setRadar(await radarCap.restore(remote, { id: item.id }))
    } catch (e) {
      toast(`Could not bring it back: ${message(e)}`)
    }
  }
  const when = new Date(item.at).toLocaleDateString([], {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  })
  return (
    <li className="flex min-w-0 items-center gap-2 px-3 py-1 text-xs text-muted-foreground">
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm text-foreground">{item.title}</span>
        <span className="truncate">
          {[
            when,
            item.reason ?? (item.byPerson ? 'Done' : `Gone from ${SOURCE_LABELS[item.source]}`),
          ].join(' · ')}
        </span>
      </div>
      {broughtBack(item) && (
        <Button variant="ghost" size="sm" onClick={() => void restore()}>
          Restore
        </Button>
      )}
    </li>
  )
}

export function OverviewPanel({ radar }: { radar: RadarPayload }): React.JSX.Element {
  const newTask = useSetAtom(newTaskAtom)
  const newProject = useSetAtom(newProjectAtom)
  const [group, setGroup] = useAtom(overviewGroupAtom)
  const view = radar.view
  const open =
    view.now.length +
    view.next.length +
    view.followUps.length +
    view.waiting.length +
    view.later.length +
    view.blocked.length
  const writing = radar.writing
  const cases = radar.cases.filter((c) => !c.done)
  const doneCases = radar.cases.filter((c) => c.done)
  const nothing = open === 0 && writing.length === 0 && cases.length === 0

  const column = 'mx-auto flex w-full max-w-3xl flex-col gap-6'
  return (
    <div className="flex flex-col gap-6">
      <div className={column}>
        <div className="flex flex-col gap-3">
          <AskRadar />
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" onClick={() => newTask({})}>
              <Plus aria-hidden />
              New task
            </Button>
            <Button size="sm" variant="outline" onClick={() => newProject(true)}>
              <FolderPlus aria-hidden />
              New project
            </Button>
          </div>
          <SourceStrip />
        </div>
        {radar.focus !== null && <FocusBlock focus={radar.focus} />}
        <Suggestions radar={radar} />
        {nothing ? (
          <EmptyState
            icon={Radar}
            title={
              view.unread > 0 ? 'Nothing to do yet: triage is still reading' : 'Nothing needs you'
            }
            description="Radar reads your sources by itself. Add what someone asked you in person."
            action={{ label: 'New task', onClick: () => newTask({}) }}
          />
        ) : (
          <ToggleGroup
            type="single"
            size="sm"
            variant="outline"
            aria-label="Group the items"
            value={group}
            onValueChange={(g) => g !== '' && setGroup(g as OverviewGroup)}
          >
            <ToggleGroupItem value="project">Projects</ToggleGroupItem>
            <ToggleGroupItem value="priority">All items</ToggleGroupItem>
          </ToggleGroup>
        )}
        {!nothing && group === 'priority' && (
          <>
            {writing.length > 0 && (
              <section className="flex flex-col gap-1" aria-label="Being written">
                <SectionLabel>Being written</SectionLabel>
                <ItemGroup>
                  {writing.map((w) => (
                    <WritingCard key={w.key} writing={w} />
                  ))}
                </ItemGroup>
              </section>
            )}
            {cases.length > 0 && (
              <section className="flex flex-col gap-1" aria-label="Cases">
                <SectionLabel>
                  Cases <span className="tabular-nums">{cases.length}</span>
                </SectionLabel>
                <div role="list" className="grid gap-2 sm:grid-cols-2">
                  {cases.map((c) => (
                    <CaseCard key={c.path} c={c} />
                  ))}
                </div>
              </section>
            )}
            <Band title="Now" items={view.now} />
            <Band title="Next" items={view.next} />
            <Band title="Follow up" items={view.followUps} />
            <Band title="Waiting on others" items={view.waiting} />
            <Folded title="Later" count={view.later.length}>
              <ItemGroup role="list">
                {view.later.map((i) => (
                  <RadarRow key={i.id} item={i} />
                ))}
              </ItemGroup>
            </Folded>
            <Folded title="Blocked" count={view.blocked.length}>
              <ItemGroup role="list">
                {view.blocked.map((i) => (
                  <RadarRow key={i.id} item={i} />
                ))}
              </ItemGroup>
            </Folded>
          </>
        )}
      </div>
      {group === 'project' && (!nothing || radar.projectNames.length > 0) && (
        <ProjectsBoard radar={radar} />
      )}
      <div className={column}>
        <Folded title="Closed this week" count={radar.closed.length}>
          <ul className="flex flex-col">
            {radar.closed.map((c) => (
              <ClosedRow key={`${c.id}@${c.at}`} item={c} />
            ))}
          </ul>
        </Folded>
        <Folded title="Done cases" count={doneCases.length}>
          <div role="list" className="grid gap-2 sm:grid-cols-2">
            {doneCases.map((c) => (
              <CaseCard key={c.path} c={c} />
            ))}
          </div>
        </Folded>
        <Folded title="Set aside by triage" count={view.setAside.length}>
          <ul className="flex flex-col">
            {view.setAside.map((s) => (
              <SetAsideRow key={s.id} item={s} />
            ))}
          </ul>
        </Folded>
      </div>
      <NewTaskDialog projects={projectChoices(radar)} />
      <NewProjectDialog />
      <ItemSheet />
      <DoneNoteDialog />
      <CaseSheet />
      <StartDialog />
    </div>
  )
}
