/**
 * Focus's left column: everything, then each project with its open cases
 * nested under it, each row with where the ball is and how many items are
 * open in it. Choosing a row chooses the scope the open tasks and the chat
 * keep to.
 * Props only: the scopes come from `scopesOf`, the choice goes to `onPick`.
 * The rows are one stop in the tab order; the arrows walk them.
 */
import { Briefcase, FolderKanban, Layers } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { EmptyState, ErrorState, LoadingRows } from '@/composites/empty-state'
import type { Scope } from '../../shared/scopes'
import type { ScopeId } from '../../shared/receipts'
import { BALL_WORDS, BallMark } from './ball-mark'
import { useRovingList } from './use-roving-list'

export interface ProjectRailProps {
  /** The scopes from `scopesOf`; null while Radar is read. */
  scopes: readonly Scope[] | null
  /** The scope chosen now. */
  chosen: ScopeId
  onPick: (scope: ScopeId) => void
  /** Why the scopes could not be read; shown with Retry. */
  error?: string | null
  /** Read Radar again, after an error. */
  onRetry: () => void
  /** What a rail with no project offers: making one. */
  onNewProject?: () => void
}

const GLYPH = { all: Layers, project: FolderKanban, case: Briefcase } as const

function RailRow({
  scope,
  chosen,
  onPick,
  roving,
}: {
  scope: Scope
  chosen: boolean
  onPick: (scope: ScopeId) => void
  roving: ReturnType<ReturnType<typeof useRovingList>['rowProps']>
}): React.JSX.Element {
  const Glyph = GLYPH[scope.kind]
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant={chosen ? 'secondary' : 'ghost'}
          size="row"
          aria-current={chosen ? 'true' : undefined}
          aria-label={`${scope.title}, ${scope.ball === 'none' ? '' : `${BALL_WORDS[scope.ball]}, `}${scope.count} open`}
          className="w-full min-w-0"
          onClick={() => onPick(scope.id)}
          {...roving}
        >
          <Glyph aria-hidden className="text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">{scope.title}</span>
          <BallMark ball={scope.ball} />
          <span className="text-xs tabular-nums text-muted-foreground">{scope.count}</span>
        </Button>
      </TooltipTrigger>
      <TooltipContent side="right">
        {scope.title} · {BALL_WORDS[scope.ball]} · {scope.count} open
      </TooltipContent>
    </Tooltip>
  )
}

export function ProjectRail({
  scopes,
  chosen,
  onPick,
  error = null,
  onRetry,
  onNewProject,
}: ProjectRailProps): React.JSX.Element {
  const list = scopes ?? []
  const { onKeyDown, rowProps } = useRovingList(
    list.map((s) => s.id),
    chosen,
  )
  if (error !== null) {
    return <ErrorState title="Projects could not be read" message={error} onRetry={onRetry} />
  }
  if (scopes === null) return <LoadingRows label="Loading projects" lines={1} />

  const row = (s: Scope): React.JSX.Element => (
    <RailRow scope={s} chosen={s.id === chosen} onPick={onPick} roving={rowProps(s.id)} />
  )
  const top = list.filter((s) => s.parent === undefined || s.parent === 'all')
  const under = (s: Scope): Scope[] => list.filter((x) => x.parent === s.id)
  return (
    <nav aria-label="Projects" className="flex min-h-0 flex-col gap-3">
      <ul role="list" className="flex flex-col gap-1" onKeyDown={onKeyDown}>
        {top.map((s) => {
          const cases = s.kind === 'project' ? under(s) : []
          return (
            <li key={s.id} className="flex min-w-0 flex-col gap-1">
              {row(s)}
              {cases.length > 0 && (
                <ul
                  role="list"
                  aria-label={`Cases in ${s.title}`}
                  className="flex flex-col gap-1 ps-4"
                >
                  {cases.map((c) => (
                    <li key={c.id} className="min-w-0">
                      {row(c)}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          )
        })}
      </ul>
      {top.length <= 1 && (
        <EmptyState
          title="No projects yet"
          description="Work Radar finds is listed under Everything until a project claims it."
          {...(onNewProject === undefined
            ? {}
            : { action: { label: 'New project', onClick: onNewProject } })}
        />
      )}
    </nav>
  )
}
