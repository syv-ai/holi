/**
 * The Time tab (docs/features/radar.md, Time and the week): where today and
 * the week went per project (at work, in focus blocks, in meetings), how many
 * projects are open at once against the person's own limit, and what closed.
 * It reports; it does not judge. Projects are named in `Radar/radar.yaml`.
 */
import { useSetAtom } from 'jotai'
import { Clock, FolderCog } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { EmptyState } from '@/composites/empty-state'
import { SectionLabel } from '@/composites/section-label'
import type { RadarPayload } from '../main/radar'
import { formatMinutes, type ProjectTime } from '../shared/review'
import { editProjectsAtom } from './state'

const totalOf = (p: ProjectTime): number => Math.max(p.attention, p.focus) + p.meetings

function Rows({ title, rows }: { title: string; rows: readonly ProjectTime[] }): React.JSX.Element {
  const max = Math.max(1, ...rows.map(totalOf))
  return (
    <section className="flex flex-col gap-2" aria-label={title}>
      <SectionLabel>{title}</SectionLabel>
      {rows.length === 0 ? (
        <span className="text-sm text-muted-foreground">Nothing recorded yet.</span>
      ) : (
        <ul className="flex flex-col gap-3">
          {rows.map((r) => {
            const detail = [
              r.focus > 0 ? `${formatMinutes(r.focus)} in focus` : '',
              r.meetings > 0 ? `${formatMinutes(r.meetings)} in meetings` : '',
            ].filter((d) => d !== '')
            return (
              <li key={r.project} className="flex flex-col gap-1">
                <div className="flex min-w-0 items-baseline justify-between gap-2 text-sm">
                  <span className="truncate">{r.project}</span>
                  <span className="shrink-0 tabular-nums">{formatMinutes(totalOf(r))}</span>
                </div>
                <Progress
                  aria-label={`${r.project}: ${formatMinutes(totalOf(r))}`}
                  value={Math.round((totalOf(r) / max) * 100)}
                />
                {detail.length > 0 && (
                  <span className="text-xs text-muted-foreground">{detail.join(' · ')}</span>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

export function TimePanel({ radar }: { radar: RadarPayload }): React.JSX.Element {
  const editProjects = useSetAtom(editProjectsAtom)
  const r = radar.review
  const limit = radar.projectLimit
  const over = limit > 0 && r.activeProjects > limit
  const edit = (
    <Button variant="outline" size="sm" onClick={() => void editProjects()}>
      <FolderCog aria-hidden />
      Edit projects and people
    </Button>
  )
  return (
    <div className="flex flex-col gap-6">
      {radar.configWarnings.length > 0 && (
        <Alert variant="warning">
          <AlertTitle>Radar/radar.yaml has something it cannot read</AlertTitle>
          <AlertDescription>{radar.configWarnings.join(' ')}</AlertDescription>
        </Alert>
      )}
      {r.week.length === 0 ? (
        <EmptyState
          icon={Clock}
          title="No time recorded yet"
          description="Radar counts the time between your prompts to Claude Code, your focus blocks and your meetings. Name your projects so it can group them."
          action={{ label: 'Edit projects and people', onClick: () => void editProjects() }}
        />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span>
              {r.activeProjects} project{r.activeProjects === 1 ? '' : 's'} this week
              {limit > 0 ? `, your limit is ${limit}` : ''}
            </span>
            {over && <Badge variant="warning">Over your limit</Badge>}
          </div>
          <span className="text-xs text-muted-foreground">
            {[
              `${r.closedWeek} closed this week, ${r.closedToday} today`,
              `${formatMinutes(r.focusWeekMinutes)} in focus blocks`,
              `${r.switchesToday} switch${r.switchesToday === 1 ? '' : 'es'} today`,
            ].join(' · ')}
          </span>
          <Rows title="Today" rows={r.today} />
          <Rows title="The last 7 days" rows={r.week} />
          <div>{edit}</div>
        </>
      )}
    </div>
  )
}
