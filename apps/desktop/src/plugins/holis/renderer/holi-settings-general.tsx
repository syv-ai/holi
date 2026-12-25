import { useAtomValue, useSetAtom } from 'jotai'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { appModeAtom, openPathAtom } from '@/plugin-api'
import {
  DEFAULT_HOLI_COLOUR,
  HOLI_COLOURS,
  HOLI_MASCOTS,
  HOLI_MASCOT_LABELS,
  type HoliMascot,
} from '@holi/shared'
import { beyondRulesWords } from './agent-run-words'
import {
  holiOpenRunsAtom,
  holiSettingsAtom,
  holisRemovingAtom,
  pendingApprovalAtom,
  removeHoliAtom,
  updateHoliAtom,
  type HoliSummary,
} from './state'
import { PixelPersona } from '@/composites/pixel-persona/pixel-persona'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Group, Row, LinesField } from './holi-settings-parts'

const MODELS = [
  { value: 'default', label: 'Default' },
  { value: 'opus', label: 'Opus' },
  { value: 'sonnet', label: 'Sonnet' },
  { value: 'haiku', label: 'Haiku' },
]

function runNote(name: string, count: number, idle: boolean, leaving: boolean): string {
  const one = count === 1
  if (leaving)
    return `Stopping ${one ? 'the run. What it' : 'the runs. What they'} already changed stays.`
  const state = `${idle ? 'still open' : 'in progress'} on this machine`
  return one
    ? `A run of ${name} is ${state}. Removing it stops that run. What the run already changed stays.`
    : `${count} runs of ${name} are ${state}. Removing it stops them. What they already changed stays.`
}

const reveal = (el: HTMLElement | null): void => el?.scrollIntoView({ block: 'nearest' })

export function General({ holi, onError }: { holi: HoliSummary; onError: (m: string) => void }) {
  const { count, idle } = useAtomValue(holiOpenRunsAtom)[holi.path] ?? { count: 0, idle: false }
  const leaving = useAtomValue(holisRemovingAtom).has(holi.path)
  const remove = useSetAtom(removeHoliAtom)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const [refusal, setRefusal] = useState<string | null>(null)
  const update = useSetAtom(updateHoliAtom)
  const close = useSetAtom(holiSettingsAtom)
  const approve = useSetAtom(pendingApprovalAtom)
  const setMode = useSetAtom(appModeAtom)
  const openPath = useSetAtom(openPathAtom)
  const [name, setName] = useState(holi.name)
  const [removing, setRemoving] = useState(false)
  useEffect(() => setName(holi.name), [holi.name])

  const save = (edits: Parameters<typeof update>[0]['edits']) =>
    void update({ holi: holi.id, edits }).then((res) => {
      if (!res.ok) onError(res.message)
    })

  const leave = () => {
    setRefusal(null)
    void remove(holi).then((res) => {
      if (res.ok) return
      if (mounted.current) setRefusal(res.message)
      else toast.error(`${holi.name} was not removed.`, { description: res.message })
    })
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col items-center gap-3 pt-2">
        <Popover>
          <PopoverTrigger asChild>
            <Button variant="outline" className="h-auto" aria-label="Change its face and colour">
              <span className="py-2">
                <PixelPersona
                  name={holi.mascot ?? 'strategist'}
                  color={holi.color ?? DEFAULT_HOLI_COLOUR}
                  crop="full"
                  scale={2}
                />
              </span>
            </Button>
          </PopoverTrigger>
          <PopoverContent>
            <ToggleGroup
              type="single"
              size="sm"
              spacing={1}
              aria-label="Face"
              className="grid grid-cols-5"
              value={holi.mascot ?? ''}
              onValueChange={(m) => m !== '' && save({ mascot: m as HoliMascot })}
            >
              {HOLI_MASCOTS.map((m) => (
                <ToggleGroupItem key={m} value={m} aria-label={HOLI_MASCOT_LABELS[m]}>
                  <PixelPersona name={m} color={holi.color ?? DEFAULT_HOLI_COLOUR} still />
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            <div className="h-px bg-divider" />
            <ToggleGroup
              type="single"
              size="sm"
              spacing={1}
              aria-label="Colour"
              className="grid grid-cols-6"
              value={holi.color ?? ''}
              onValueChange={(c) => c !== '' && save({ color: c })}
            >
              {HOLI_COLOURS.map((c) => (
                <ToggleGroupItem key={c} value={c} aria-label={`Colour ${c}`}>
                  {}
                  <span
                    className="size-4 rounded-full bg-(--swatch)"
                    style={{ '--swatch': c } as React.CSSProperties}
                  />
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </PopoverContent>
        </Popover>
        <Input
          aria-label="Name"
          className="max-w-60 text-center font-medium"
          maxLength={40}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => {
            if (name.trim() !== '' && name.trim() !== holi.name) save({ name: name.trim() })
            else setName(holi.name)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
          }}
        />
      </div>

      <Group title="Model">
        <Row
          label="Model"
          hint="What it thinks and replies with."
          control={
            <Select
              value={holi.model ?? 'default'}
              onValueChange={(v) => save({ model: v === 'default' ? null : v })}
            >
              <SelectTrigger size="sm" className="w-36" aria-label="Model">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {[
                  ...MODELS,
                  ...(holi.model !== undefined && !MODELS.some((m) => m.value === holi.model)
                    ? [{ value: holi.model, label: holi.model }]
                    : []),
                ].map((m) => (
                  <SelectItem key={m.value} value={m.value}>
                    {m.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
        <Row
          label="Permissions"
          hint={`What it may do, one Claude Code rule a line. ${beyondRulesWords(holi.agentRun).rest}`}
        >
          <LinesField
            label="Permissions"
            value={holi.allow ?? []}
            placeholder={'Edit(tilbud/**)\nBash(holi google read:*)'}
            onSave={(allow) => save({ allow })}
          />
        </Row>
      </Group>

      <Group title="Documents" blurb="What it can be sent from a document's Agent menu.">
        <Row
          label="Takes"
          hint="Vault paths, one a line, like kunder/**/*.md. Empty: any document."
        >
          <LinesField
            label="Documents it takes"
            value={holi.accepts ?? []}
            placeholder="kunder/**/*.md"
            onSave={(accepts) => save({ accepts })}
          />
        </Row>
      </Group>

      <Group title="On this machine">
        <Row
          label="Approval"
          hint={
            holi.status === 'approved'
              ? 'Approved here: sends run at once.'
              : holi.status === 'changed'
                ? 'Changed since you approved it here.'
                : 'Not approved here yet.'
          }
          control={
            holi.status === 'approved' || holi.status === 'invalid' ? undefined : (
              <Button size="xs" variant="secondary" onClick={() => approve({ holi })}>
                Review and approve
              </Button>
            )
          }
        />
        <Row
          label="Its file"
          hint={holi.path}
          control={
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                close(null)
                setMode('documents')
                void openPath(holi.path)
              }}
            >
              Open
            </Button>
          }
        />
      </Group>

      <Group title="Remove">
        <Row
          label={`Remove ${holi.name}`}
          hint={
            holi.link
              ? 'It is a link. Only the link leaves the vault, and what it points to stays.'
              : holi.local
                ? holi.folder
                  ? 'Its folder, soul and memory are only on this machine, so removing them is final.'
                  : 'Its file is only on this machine, so removing it is final.'
                : holi.folder
                  ? 'Its folder leaves the vault, soul and memory with it. Git keeps the history.'
                  : 'Only its file leaves the vault. Git keeps the history.'
          }
          control={
            removing || leaving ? (
              <div className="flex items-center gap-1">
                {!leaving && (
                  <Button size="xs" variant="ghost" onClick={() => setRemoving(false)}>
                    Cancel
                  </Button>
                )}
                <Button size="xs" variant="destructive" disabled={leaving} onClick={leave}>
                  {leaving ? 'Removing…' : 'Remove'}
                </Button>
              </div>
            ) : (
              <Button size="xs" variant="ghost" onClick={() => setRemoving(true)}>
                Remove…
              </Button>
            )
          }
        >
          {(removing || leaving) && count > 0 && (
            <p ref={reveal} role="note" className="text-sm">
              {runNote(holi.name, count, idle, leaving)}
            </p>
          )}
          {refusal !== null && (
            <p ref={reveal} role="alert" className="text-sm text-destructive">
              {refusal}
            </p>
          )}
        </Row>
      </Group>
    </div>
  )
}
