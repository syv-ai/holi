/**
 * After MonoCode's automation editor (MIT, Copyright (c) 2026 Nick; see
 * ../../holis/NOTICE.md).
 */
import { useAtomValue, useSetAtom, useStore } from 'jotai'
import { ChevronDown, Ellipsis, Play, Plus, ShieldCheck } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { activeRemoteAtom, agentProviderSettingAtom, cn, toast, useAgentLabel } from '@/plugin-api'
import type { AgentProviderId, VaultRun } from '@holi/shared'
import {
  cronOfTrigger,
  isWholeIdentifier,
  quoteExactIdentifier,
  runRuleReasonText,
} from '@holi/shared'
import { HoliPicker } from './holi-picker'
import { agentRunCap, holiContextCap, schedulesCap, type ScheduleSummary } from './schedules-cap'
import {
  automationsFaultAtom,
  automationsRemovingAtom,
  automationsRunningAtom,
  DELETING_STOPS_ITS_RUN,
  removeAutomationAtom,
  selectAutomationAtom,
} from './state'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Frame, FramePanel } from '@/components/ui/frame'
import { IconButton } from '@/composites/icon-button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { type Draft, same } from './automation-draft'
import { cronFor, Pill, KINDS, retype, TriggerRow } from './automation-triggers'
import { EVENTS, eventError, EventRow } from './automation-events'
import { RunHistory } from './automation-run-history'
import { UnreadAutomation } from './unread-automation'

const MODELS = [
  { value: 'default', label: 'Default model' },
  { value: 'opus', label: 'Opus' },
  { value: 'sonnet', label: 'Sonnet' },
  { value: 'haiku', label: 'Haiku' },
]

const CATCH_UP = [
  { value: 'always', label: 'Always, once' },
  { value: '0', label: 'Do not catch up' },
  { value: '30', label: '30 minutes' },
  { value: '120', label: '2 hours' },
  { value: '720', label: '12 hours' },
  { value: '1440', label: '24 hours' },
]

function AllowPill({
  allow,
  onChange,
  provider,
}: {
  allow: string[]
  onChange: (allow: string[]) => void
  provider: string
}): React.JSX.Element {
  const [edit, setEdit] = useState<{ text: string; rules: string[] } | null>(null)
  const text = edit?.rules === allow ? edit.text : allow.join('\n')
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="secondary" size="xs">
          <ShieldCheck className="size-3.5" />
          {allow.length === 0 ? 'No extra rules' : `${allow.length} allowed`}
          <ChevronDown className="size-3" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" size="lg">
        <p className="type-caption">
          These rules are passed to {provider} only when supported; the agent may not enforce them.
          Enter one per line. Name a folder for writes, like{' '}
          <code className="font-mono">Edit(tilbud/**)</code>, or a command for shell access. The
          execution summary shows whether this agent enforces rules.
        </p>
        <Textarea
          aria-label="Allowed without asking"
          className="min-h-28 font-mono text-xs"
          placeholder={'Bash(holi google read:*)\nEdit(Projects/task.*.md)'}
          value={text}
          onChange={(e) => {
            const rules = e.target.value
              .split('\n')
              .map((l) => l.trim())
              .filter((l) => l !== '')
            setEdit({ text: e.target.value, rules })
            onChange(rules)
          }}
        />
      </PopoverContent>
    </Popover>
  )
}

export function AutomationEditor({
  summary,
  initial,
}: {
  summary?: ScheduleSummary
  initial: Draft
}): React.JSX.Element {
  const store = useStore()
  const remote = useAtomValue(activeRemoteAtom)
  const provider = useAtomValue(agentProviderSettingAtom)
  const [resolvedProvider, setResolvedProvider] = useState<AgentProviderId | null>(null)
  const providerLabel = useAgentLabel(resolvedProvider)
  const running = useAtomValue(automationsRunningAtom)
  const faulted = useAtomValue(automationsFaultAtom) !== null
  const select = useSetAtom(selectAutomationAtom)
  const [draft, setDraft] = useState(initial)
  const [baseline, setBaseline] = useState(initial)
  const [revision, setRevision] = useState<string | undefined | null>(summary?.revision)
  if (!same(baseline, initial)) {
    const keys = new Set([
      ...Object.keys(baseline),
      ...Object.keys(initial),
      ...Object.keys(draft),
    ]) as Set<keyof Draft>
    const next = { ...initial }
    for (const key of keys) {
      if (JSON.stringify(draft[key]) !== JSON.stringify(baseline[key])) {
        if (draft[key] === undefined) delete next[key]
        else Object.assign(next, { [key]: draft[key] })
      }
    }
    if (!same(draft, baseline) && summary?.revision !== revision) setRevision(null)
    setBaseline(initial)
    setDraft(next)
  }
  const dirty = !same(draft, initial)
  if (!dirty && revision !== summary?.revision) setRevision(summary?.revision)
  const remove = useSetAtom(removeAutomationAtom)
  const leaving = useAtomValue(automationsRemovingAtom).has(summary?.path ?? '')
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const [applying, setBusy] = useState(false)
  const busy = applying || leaving
  const [error, setError] = useState<string | null>(null)
  const [advanced, setAdvanced] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [execution, setExecution] = useState<VaultRun | null | undefined>()
  useEffect(() => {
    let gone = false
    setExecution(undefined)
    setResolvedProvider(null)
    if (remote === null || provider === null) return
    void (async () => {
      const actual =
        draft.holi === undefined
          ? provider
          : (await holiContextCap.context(remote, { holi: draft.holi })).provider
      const result = await agentRunCap.vaultRun(remote, { provider: actual })
      if (!gone) {
        setResolvedProvider(actual)
        setExecution(result)
      }
    })().catch(() => {
      if (!gone) setExecution(null)
    })
    return () => {
      gone = true
    }
  }, [remote, provider, draft.holi])
  const isNew = summary === undefined
  const triggerErrors = [
    ...draft.triggers.map((t) => cronFor(t).error),
    ...draft.on.map(eventError),
  ].filter(Boolean)
  const oneOff = summary?.at
  const triggerCount = draft.triggers.length + draft.on.length + (oneOff === undefined ? 0 : 1)
  const canSave =
    draft.name.trim() !== '' &&
    draft.prompt.trim() !== '' &&
    triggerCount > 0 &&
    triggerErrors.length === 0 &&
    (!draft.active || (execution !== undefined && execution !== null)) &&
    (isNew || dirty)

  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }))
  const fail = (err: unknown) => setError(err instanceof Error ? err.message : String(err))

  async function apply(fn: () => Promise<void>) {
    if (remote === null) return
    setBusy(true)
    setError(null)
    try {
      await fn()
    } catch (err) {
      fail(err)
    } finally {
      setBusy(false)
    }
  }

  const leave = (path: string) => {
    setError(null)
    void remove(path).catch((err: unknown) => {
      if (mounted.current) fail(err)
      else
        toast.error(`“${draft.name}” was not deleted.`, {
          description: err instanceof Error ? err.message : String(err),
        })
    })
  }

  const save = () =>
    apply(async () => {
      if (summary?.revision !== revision)
        throw new Error(
          'This automation changed on disk. Copy your edits, then reset to review the changes.',
        )
      const saved = await schedulesCap.save(remote!, {
        ...(summary === undefined ? {} : { path: summary.path, revision: summary.revision }),
        draft: {
          name: draft.name.trim(),
          crons: draft.triggers.map((t) => cronOfTrigger(t)),
          on: draft.on,
          prompt: draft.prompt,
          allow: draft.allow,
          ...(draft.holi === undefined ? {} : { holi: draft.holi }),
          ...(draft.model === undefined ? {} : { model: draft.model }),
          ...(draft.catchUpMinutes === undefined ? {} : { catchUpMinutes: draft.catchUpMinutes }),
        },
      })
      if (store.get(activeRemoteAtom) !== remote || !mounted.current) return
      setRevision(saved.revision)
      if (isNew) select(saved.path)
      if (
        draft.active &&
        execution !== undefined &&
        execution !== null &&
        (isNew || draft.active !== baseline.active || summary?.status === 'on') &&
        saved.status !== 'on' &&
        saved.fingerprint !== undefined
      ) {
        try {
          await schedulesCap.enable(remote!, {
            schedule: saved.path,
            fingerprint: saved.fingerprint,
          })
        } catch (error) {
          if (!isNew) throw error
          if (store.get(activeRemoteAtom) === remote)
            toast.error('Saved, but not activated.', {
              description: error instanceof Error ? error.message : String(error),
            })
        }
      } else if (
        !draft.active &&
        draft.active !== baseline.active &&
        (saved.status === 'on' || saved.waiting)
      ) {
        await schedulesCap.disable(remote!, { schedule: saved.path })
      }
    })

  const runNow = ({ path, name }: ScheduleSummary) =>
    apply(async () => {
      const run = await schedulesCap.run(remote!, { schedule: path })
      if (run.outcome !== 'skipped' || store.get(activeRemoteAtom) !== remote) return
      toast.info(`“${name}” was skipped`, {
        id: `automation-skipped:${path}`,
        description: run.message,
      })
    })

  const toggle = (on: boolean) => {
    if (on && (execution === undefined || execution === null)) return
    if (faulted && summary !== undefined && !dirty) return
    if (summary === undefined || dirty) {
      set({ active: on })
      return
    }
    void apply(async () => {
      if (on) {
        if (summary.fingerprint === undefined) throw new Error(summary.error ?? 'It cannot run.')
        await schedulesCap.enable(remote!, {
          schedule: summary.path,
          fingerprint: summary.fingerprint,
        })
      } else await schedulesCap.disable(remote!, { schedule: summary.path })
      set({ active: on })
    })
  }

  if (summary?.unread !== undefined && !dirty) {
    return <UnreadAutomation summary={summary} file={summary.unread} />
  }

  const header = (
    <div className="flex shrink-0 flex-col gap-2.5 border-b border-divider">
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-2.5 px-8 pt-5 pb-4">
        <div className="flex items-start gap-6">
          <Input
            autoFocus={isNew}
            aria-label="Automation name"
            placeholder="Untitled"
            className="min-w-0 flex-1 bg-transparent text-xl font-semibold tracking-tight"
            value={draft.name}
            onChange={(e) => set({ name: e.target.value })}
          />
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
            {(isNew || dirty) && (
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => {
                  if (isNew) {
                    select('list')
                    return
                  }
                  setDraft(initial)
                  setBaseline(initial)
                  setError(null)
                }}
              >
                {isNew ? 'Cancel' : 'Reset'}
              </Button>
            )}
            {!isNew && (
              <Button
                variant="outline"
                size="sm"
                disabled={busy || faulted || summary.status !== 'on' || dirty}
                onClick={() => void runNow(summary)}
              >
                <Play className="size-3.5" />
                Run now
              </Button>
            )}
            <Button size="sm" disabled={busy || faulted || !canSave} onClick={() => void save()}>
              {isNew ? 'Create' : 'Save'}
            </Button>
          </div>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2 type-caption">
          <Switch
            size="sm"
            checked={draft.active}
            aria-label="Active on this machine"
            disabled={busy || faulted || execution === undefined}
            onCheckedChange={toggle}
          />
          <span>
            {summary?.status === 'changed' && !dirty
              ? 'Changed: turn it on again to approve'
              : !draft.active
                ? 'Inactive'
                : summary?.waiting
                  ? 'On, waiting'
                  : 'Active'}
          </span>
          <span aria-hidden="true" className="ms-2 h-3 w-px bg-divider" />
          <HoliPicker
            value={draft.holi}
            onChange={(holi) =>
              setDraft(({ holi: _old, ...d }) => (holi === undefined ? d : { ...d, holi }))
            }
          />
          <span className="type-caption" role="note">
            {execution === undefined
              ? 'Checking execution limits…'
              : execution === null
                ? `${providerLabel ?? (draft.holi === undefined ? provider : 'Holi agent') ?? 'Configured agent'}: limits unavailable; schedule activation is blocked.`
                : `${providerLabel ?? resolvedProvider ?? 'Configured agent'}: ${execution.beyondRules === 'asks' ? 'uses its native approval prompts' : execution.beyondRules === 'refused' ? 'does not ask; writes are limited by the configured rules' : 'does not ask and does not enforce configured rules'}${execution.holiCommands ? '; Holi commands available.' : '; Holi commands unavailable.'}`}
          </span>
          {!isNew && (
            <>
              <span aria-hidden="true" className="h-3 w-px bg-divider" />
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <IconButton label="More" size="icon-xs">
                    <Ellipsis />
                  </IconButton>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  <DropdownMenuItem variant="destructive" onSelect={() => setRemoving(true)}>
                    Delete automation…
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <span className="min-w-0 font-mono break-all">
                {isWholeIdentifier(summary.path)
                  ? summary.path
                  : quoteExactIdentifier(summary.path)}
              </span>
            </>
          )}
        </div>
        {(removing || leaving) && summary !== undefined && (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
            {running.has(summary.path) && (
              <p role="note" className="basis-full">
                {leaving
                  ? 'Stopping the run. What it already changed stays.'
                  : DELETING_STOPS_ITS_RUN}
              </p>
            )}
            <span className="min-w-0 flex-1 text-muted-foreground">
              Delete “{summary.name}”?{' '}
              {summary.local
                ? 'Its file is only on this machine, so deleting it is final.'
                : 'Its file leaves the vault for everyone; git keeps it.'}
            </span>
            {!leaving && (
              <Button size="xs" variant="ghost" onClick={() => setRemoving(false)}>
                Cancel
              </Button>
            )}
            <Button
              size="xs"
              variant="destructive"
              disabled={busy || faulted}
              onClick={() => leave(summary.path)}
            >
              {leaving ? 'Deleting…' : 'Delete'}
            </Button>
          </div>
        )}
        {(error ?? (summary?.status === 'invalid' ? summary.error : undefined)) !== undefined && (
          <p role="alert" className="text-sm text-destructive">
            {runRuleReasonText(error ?? summary?.error ?? '')}
          </p>
        )}
      </div>
    </div>
  )

  const settings = (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-8 px-8 py-5 pb-10">
      <section aria-label="Triggers" className="flex flex-col gap-3">
        <h2 className="px-1 type-eyebrow">Triggers</h2>
        <Frame stacked spacing="sm">
          {triggerCount > 0 && (
            <FramePanel>
              <ul className="flex flex-col">
                {oneOff !== undefined && (
                  <li className="text-sm">Once · {oneOff.replace('T', ' ')}</li>
                )}
                {draft.triggers.map((t, i) => (
                  <TriggerRow
                    key={i}
                    trigger={t}
                    onChange={(next) =>
                      set({ triggers: draft.triggers.map((x, j) => (j === i ? next : x)) })
                    }
                    onRemove={() => set({ triggers: draft.triggers.filter((_, j) => j !== i) })}
                  />
                ))}
                {draft.on.map((t, i) => (
                  <EventRow
                    key={`on-${i}`}
                    trigger={t}
                    onChange={(next) => set({ on: draft.on.map((x, j) => (j === i ? next : x)) })}
                    onRemove={() => set({ on: draft.on.filter((_, j) => j !== i) })}
                  />
                ))}
              </ul>
            </FramePanel>
          )}
          <FramePanel flush>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="lg"
                  className="w-full justify-start font-normal text-muted-foreground hover:text-foreground"
                  disabled={triggerCount >= 20}
                >
                  <Plus className="size-3.5" />
                  Add trigger
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-56">
                {oneOff === undefined && (
                  <>
                    <DropdownMenuLabel>On a schedule</DropdownMenuLabel>
                    {KINDS.map((k) => (
                      <DropdownMenuItem
                        key={k.value}
                        onSelect={() =>
                          set({
                            triggers: [
                              ...draft.triggers,
                              retype({ kind: 'weekdays', time: '09:00' }, k.value),
                            ],
                          })
                        }
                      >
                        {k.label}
                      </DropdownMenuItem>
                    ))}
                    <DropdownMenuSeparator />
                  </>
                )}
                <DropdownMenuLabel>On an event</DropdownMenuLabel>
                {EVENTS.map((e) => (
                  <DropdownMenuItem
                    key={e.label}
                    onSelect={() => set({ on: [...draft.on, e.trigger] })}
                  >
                    {e.label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </FramePanel>
        </Frame>
        {triggerCount === 0 && (
          <p className="px-1 type-caption">
            Add a trigger: an automation runs only when one comes due or happens.
          </p>
        )}
        {summary?.pendingEvents !== undefined && summary.pendingEvents > 0 && (
          <p className="px-1 type-caption" role="status">
            {summary.pendingEvents} {summary.pendingEvents === 1 ? 'event' : 'events'} waiting
          </p>
        )}
      </section>

      <section aria-label="Instructions" className="flex flex-col gap-3">
        <h2 className="px-1 type-eyebrow">Instructions</h2>
        <Frame spacing="sm">
          <FramePanel flush className="flex flex-col">
            <Textarea
              aria-label="Instructions"
              className="min-h-56 resize-y bg-transparent text-sm"
              placeholder="What it should do on each run, and what to leave in the vault for you."
              value={draft.prompt}
              onChange={(e) => set({ prompt: e.target.value })}
            />
            <div className="flex flex-wrap items-center gap-1 px-2 pb-2">
              <Select
                value={draft.model ?? 'default'}
                onValueChange={(v) =>
                  setDraft(({ model: _old, ...d }) => (v === 'default' ? d : { ...d, model: v }))
                }
              >
                <SelectTrigger size="sm" aria-label="Model" className="w-auto">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {[
                    ...MODELS,
                    ...(draft.model !== undefined && !MODELS.some((m) => m.value === draft.model)
                      ? [{ value: draft.model, label: draft.model }]
                      : []),
                  ].map((m) => (
                    <SelectItem key={m.value} value={m.value}>
                      {m.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <AllowPill
                allow={draft.allow}
                onChange={(allow) => set({ allow })}
                provider={providerLabel ?? resolvedProvider ?? 'configured agent'}
              />
            </div>
          </FramePanel>
        </Frame>
        <p className="px-1 type-caption">
          Skills, @file references and built-in commands work here.
          {draft.holi !== undefined &&
            ' Its Holi adds its soul, its memory and its own rules to every run.'}
        </p>
      </section>

      <Frame spacing="sm">
        <FramePanel flush className="flex flex-col">
          <Button
            variant="ghost"
            className="h-auto w-full justify-between text-start font-normal"
            aria-expanded={advanced}
            onClick={() => setAdvanced((v) => !v)}
          >
            <span className="flex flex-col gap-0.5 py-1">
              <span className="type-body font-medium">Advanced</span>
              <span className="type-caption">Catch-up window for missed runs</span>
            </span>
            <ChevronDown
              className={cn(
                'size-3.5 text-muted-foreground',
                cn('motion-respond', advanced && 'rotate-180'),
              )}
            />
          </Button>
          {advanced && (
            <div className="flex items-center justify-between gap-4 border-t border-divider px-(--frame-panel-px) py-3">
              <span className="flex flex-col gap-0.5">
                <span className="text-sm font-medium">Missed runs</span>
                <span className="type-caption">
                  How late a run this machine slept through may still start
                </span>
              </span>
              <Pill
                label="Catch-up window"
                value={draft.catchUpMinutes === undefined ? 'always' : String(draft.catchUpMinutes)}
                options={CATCH_UP}
                onChange={(v) =>
                  setDraft(({ catchUpMinutes: _old, ...d }) =>
                    v === 'always' ? d : { ...d, catchUpMinutes: Number(v) },
                  )
                }
              />
            </div>
          )}
        </FramePanel>
      </Frame>
    </div>
  )

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-automation={summary?.path ?? 'new'}>
      {header}
      {isNew ? (
        <div className="min-h-0 flex-1 overflow-y-auto">{settings}</div>
      ) : (
        <Tabs defaultValue="settings" className="flex min-h-0 flex-1 flex-col">
          <div className="mx-auto w-full max-w-4xl px-8 pt-3">
            <TabsList>
              <TabsTrigger value="settings">Settings</TabsTrigger>
              <TabsTrigger value="history">Run history</TabsTrigger>
            </TabsList>
          </div>
          <TabsContent value="settings" className="min-h-0 flex-1 overflow-y-auto">
            {settings}
          </TabsContent>
          <TabsContent value="history" className="min-h-0 flex-1 overflow-y-auto">
            <div className="mx-auto w-full max-w-4xl px-8 py-5">
              <RunHistory runs={summary.runs} />
            </div>
          </TabsContent>
        </Tabs>
      )}
    </div>
  )
}
