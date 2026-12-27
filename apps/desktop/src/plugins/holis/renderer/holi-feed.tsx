import { useAtomValue, useSetAtom } from 'jotai'
import { ChevronRight, FileText, Plus } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { IconStackEmpty } from '@/components/ui/icon-stack-empty'
import {
  activeRemoteAtom,
  agentRunFilesAtom,
  agentRunsReviewedAtom,
  agentsSelectionAtom,
  agentSessionRowsAtom,
  cn,
  keepAgentRunAtom,
  loadAgentRunsAtom,
  reviewAgentRunAtom,
  revertAgentRunAtom,
  showAgentSessionAtom,
  useHasCapability,
  useNow,
} from '@/plugin-api'
import { relativeAge } from '@holi/shared'
import { StateLabel } from './state-label'
import {
  failed,
  holiSeenAtom,
  holiSeenKey,
  runNeedsYou,
  runState,
  type HoliRun,
  type HoliSummary,
} from './state'
import { Churn } from '@/composites/churn'
import { Button } from '@/components/ui/button'

const stamp = new Intl.DateTimeFormat(undefined, {
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
})

function Entry({
  holi,
  run,
  now,
  focused,
}: {
  holi: HoliSummary
  run: HoliRun
  now: number
  focused: boolean
}): React.JSX.Element {
  const sessions = useAtomValue(agentSessionRowsAtom)
  const remote = useAtomValue(activeRemoteAtom)
  const seen = useAtomValue(holiSeenAtom)[holiSeenKey(remote, holi.id)]
  const files = useAtomValue(agentRunFilesAtom)[run.jobId]
  const reviewed = useAtomValue(agentRunsReviewedAtom)[run.jobId]
  const review = useSetAtom(reviewAgentRunAtom)
  const keep = useSetAtom(keepAgentRunAtom)
  const revert = useSetAtom(revertAgentRunAtom)
  const show = useSetAtom(showAgentSessionAtom)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const state = runState(run, sessions)
  const needs = runNeedsYou(run, sessions, seen)
  const changed = files !== undefined && files.length > 0
  const live = sessions.some((s) => s.id === run.jobId)
  const added = files?.reduce((n, f) => n + f.added, 0) ?? 0
  const removed = files?.reduce((n, f) => n + f.removed, 0) ?? 0

  const act = (p: Promise<{ ok: boolean; message?: string } | void>) => {
    setBusy(true)
    setError(null)
    void p.catch(failed).then((res) => {
      setBusy(false)
      if (res !== undefined && !res.ok) setError(res.message ?? 'That did not work.')
    })
  }

  return (
    <article
      aria-label={`${run.path}, ${stamp.format(new Date(run.at))}`}
      data-run={run.jobId}
      data-focused={focused ? '' : undefined}
      className={cn(
        'flex flex-col gap-2 border-b border-divider px-6 py-4',
        focused && 'bg-foreground/[0.03]',
      )}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 type-caption">
        <span className="min-w-0 truncate font-mono text-foreground">{run.path}</span>
        <span className="tabular-nums">{stamp.format(new Date(run.at))}</span>
        <span className="tabular-nums">· {relativeAge(new Date(run.at).getTime(), now)}</span>
        <span className="ms-auto flex items-center gap-2">
          {needs ? (
            <StateLabel state="needs-you" />
          ) : state === 'working' ? (
            <StateLabel state="working" />
          ) : changed ? (
            <span className="flex items-center gap-1.5">
              {reviewed === 'reverted'
                ? 'Reverted'
                : reviewed === 'kept'
                  ? 'Kept'
                  : 'Changed files'}
              <Churn added={added} removed={removed} />
            </span>
          ) : run.stopped === true ? (
            <span>Stopped</span>
          ) : run.failure !== undefined ? (
            <span>Did not finish</span>
          ) : run.report === undefined ? (
            <span>No report</span>
          ) : (
            <StateLabel state="done" />
          )}
        </span>
      </div>

      {run.report !== undefined && (
        <p className="whitespace-pre-wrap type-body leading-relaxed">{run.report.text}</p>
      )}
      {run.failure !== undefined && (
        <p className="whitespace-pre-wrap type-caption">{run.failure.reason}</p>
      )}

      <div className="flex flex-wrap items-center gap-1.5">
        {changed && (
          <Button size="xs" variant="secondary" onClick={() => review(run.jobId)}>
            Review changes
          </Button>
        )}
        {changed && reviewed === undefined && state !== 'working' && (
          <>
            <Button size="xs" variant="ghost" disabled={busy} onClick={() => keep(run.jobId)}>
              Keep
            </Button>
            <Button
              size="xs"
              variant="ghost"
              disabled={busy}
              onClick={() => act(revert(run.jobId))}
            >
              Revert
            </Button>
          </>
        )}
        <Button
          size="xs"
          variant={state === 'needs-you' ? 'secondary' : 'ghost'}
          disabled={busy}
          onClick={() => act(show({ session: run.jobId, live }))}
        >
          Open session
        </Button>
      </div>
      {error !== null && <p className="text-xs text-destructive">{error}</p>}
    </article>
  )
}

function Quiet({
  holi,
  runs,
  now,
}: {
  holi: HoliSummary
  runs: HoliRun[]
  now: number
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <div className="flex flex-col border-b border-divider">
      <Button
        variant="ghost"
        size="lg"
        className="w-full justify-start type-caption font-normal hover:bg-foreground/5"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <ChevronRight className={cn('size-3.5', cn('motion-respond', open && 'rotate-90'))} />
        {runs.length} quiet {runs.length === 1 ? 'run' : 'runs'} without a report
      </Button>
      {open &&
        runs.map((r) => <Entry key={r.jobId} holi={holi} run={r} now={now} focused={false} />)}
    </div>
  )
}

export function HoliFeed({
  holi,
  focus,
}: {
  holi: HoliSummary
  focus?: string
}): React.JSX.Element {
  const sessions = useAtomValue(agentSessionRowsAtom)
  const files = useAtomValue(agentRunFilesAtom)
  const habits = useHasCapability('schedules.list')
  const select = useSetAtom(agentsSelectionAtom)
  const remote = useAtomValue(activeRemoteAtom)
  const seen = useAtomValue(holiSeenAtom)[holiSeenKey(remote, holi.id)]
  const setSeen = useSetAtom(holiSeenAtom)
  const load = useSetAtom(loadAgentRunsAtom)
  const [loadError, setLoadError] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const now = useNow()

  const jobs = holi.runs.map((r) => r.jobId)
  const states = holi.runs.map((r) => runState(r, sessions)).join(',')
  const key = `${jobs.join(',')}|${states}`
  useEffect(() => {
    setLoadError(false)
    void load(jobs).catch(() => setLoadError(true))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, attempt, load])

  useEffect(() => {
    const key = holiSeenKey(remote, holi.id)
    setSeen((s) => ({ ...s, [key]: new Date().toISOString() }))
    return () => setSeen((s) => ({ ...s, [key]: new Date().toISOString() }))
  }, [remote, holi.id, setSeen])

  useEffect(() => {
    if (focus === undefined) return
    document
      .querySelector(`[data-run="${CSS.escape(focus)}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }, [focus])

  const groups = useMemo(() => {
    const out: ({ kind: 'run'; run: HoliRun } | { kind: 'quiet'; runs: HoliRun[] })[] = []
    for (const r of holi.runs) {
      const quiet =
        r.jobId !== focus &&
        r.report === undefined &&
        r.failure === undefined &&
        !runNeedsYou(r, sessions, seen) &&
        runState(r, sessions) === 'done' &&
        files[r.jobId] !== undefined &&
        files[r.jobId]!.length === 0
      const last = out.at(-1)
      if (quiet && last?.kind === 'quiet') last.runs.push(r)
      else if (quiet) out.push({ kind: 'quiet', runs: [r] })
      else out.push({ kind: 'run', run: r })
    }
    return out
  }, [holi.runs, sessions, seen, files, focus])

  if (holi.runs.length === 0) {
    return (
      <IconStackEmpty
        icon={FileText}
        title="No runs yet"
        description={`Send ${holi.name} a document from the menu beside the document's Agent button, or give it a habit and it runs on its own.`}
        action={
          habits
            ? {
                label: 'Add a habit',
                icon: Plus,
                onClick: () => select({ owner: 'automations', id: `new:${holi.id}` }),
              }
            : undefined
        }
      />
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto" data-holi-feed={holi.id}>
      {loadError && (
        <div className="flex items-center gap-2 px-6 py-2 type-caption">
          Could not read what its runs changed.
          <Button size="xs" variant="secondary" onClick={() => setAttempt((n) => n + 1)}>
            Retry
          </Button>
        </div>
      )}
      {groups.map((g) =>
        g.kind === 'run' ? (
          <Entry
            key={g.run.jobId}
            holi={holi}
            run={g.run}
            now={now}
            focused={g.run.jobId === focus}
          />
        ) : (
          <Quiet key={g.runs[0]!.jobId} holi={holi} runs={g.runs} now={now} />
        ),
      )}
    </div>
  )
}
