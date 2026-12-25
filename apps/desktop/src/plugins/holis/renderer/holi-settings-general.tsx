import { useAtomValue, useSetAtom } from 'jotai'
import { useState } from 'react'
import { activeRemoteAtom, useKeptEdit, type KeptEdit } from '@/plugin-api'
import {
  DEFAULT_HOLI_COLOUR,
  HOLI_COLOURS,
  HOLI_MASCOTS,
  HOLI_MASCOT_LABELS,
  runRuleReasonText,
  type HoliMascot,
} from '@holi/shared'
import { beyondRulesWords } from './agent-run-words'
import { holiCap, type HoliEdits } from './holis-cap'
import {
  failed,
  loadHolisAtom,
  holiSettingsAtom,
  openHoliFileAtom,
  pendingApprovalAtom,
  updateHoliAtom,
  type HoliSummary,
} from './state'
import { FaultyFileNotice } from '@/composites/faulty-file-notice'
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

type EditKey = keyof HoliEdits

function useHoliEdits(holi: HoliSummary, remote: string | null) {
  const update = useSetAtom(updateHoliAtom)
  const [read, setRead] = useState(holi)
  if (holi.unread === undefined && read !== holi) setRead(holi)
  const name = useKeptEdit(read.name)
  const allow = useKeptEdit((read.allow ?? []).join('\n'))
  const accepts = useKeptEdit((read.accepts ?? []).join('\n'))
  const edited = name.edited || allow.edited || accepts.edited
  const [refused, setRefused] = useState<Partial<Record<EditKey, string>>>({})
  if (holi.unread !== undefined && !edited && Object.keys(refused).length > 0) setRefused({})

  const settle = (key: EditKey, refusal?: string) =>
    setRefused(({ [key]: _old, ...rest }) =>
      refusal === undefined ? rest : { ...rest, [key]: refusal },
    )
  const save = <K extends EditKey>(key: K, value: HoliEdits[K]) => {
    if (remote === null) return
    void update({ remote, holi: holi.path, edits: { [key]: value } }).then((res) =>
      settle(key, res.ok ? undefined : res.message),
    )
  }
  return {
    read,
    name,
    allow,
    accepts,
    edited,
    refusal: Object.values(refused).at(-1),
    save,
    settle,
  }
}

function Definition({
  holi,
  name,
  allow,
  accepts,
  save,
  settle,
}: {
  holi: HoliSummary
  name: KeptEdit<string>
  allow: KeptEdit<string>
  accepts: KeptEdit<string>
  save: <K extends EditKey>(key: K, value: HoliEdits[K]) => void
  settle: (key: EditKey) => void
}): React.JSX.Element {
  const close = useSetAtom(holiSettingsAtom)
  const approve = useSetAtom(pendingApprovalAtom)
  const openFile = useSetAtom(openHoliFileAtom)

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
              onValueChange={(m) => m !== '' && save('mascot', m as HoliMascot)}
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
              onValueChange={(c) => c !== '' && save('color', c)}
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
          value={name.value}
          onChange={(e) => name.set(e.target.value)}
          onBlur={() => {
            const next = name.value.trim() || name.stored
            name.set(next)
            if (next === name.stored) settle('name')
            else save('name', next)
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
              onValueChange={(v) => save('model', v === 'default' ? null : v)}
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
            text={allow}
            placeholder={'Edit(tilbud/**)\nBash(holi google read:*)'}
            onSave={(lines) => save('allow', lines)}
            onUndone={() => settle('allow')}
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
            text={accepts}
            placeholder="kunder/**/*.md"
            onSave={(lines) => save('accepts', lines)}
            onUndone={() => settle('accepts')}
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
            holi.status === 'approved' ? undefined : (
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
                openFile(holi.path)
              }}
            >
              Open
            </Button>
          }
        />
      </Group>
    </div>
  )
}

export function General({ holi, onError }: { holi: HoliSummary; onError: (m: string) => void }) {
  const remote = useAtomValue(activeRemoteAtom)
  const close = useSetAtom(holiSettingsAtom)
  const settings = useAtomValue(holiSettingsAtom)
  const openFile = useSetAtom(openHoliFileAtom)
  const reload = useSetAtom(loadHolisAtom)
  const [removing, setRemoving] = useState(false)
  const { read, edited, refusal, ...fields } = useHoliEdits(holi, remote)
  const { unread } = holi
  const problem = refusal ?? (unread === undefined ? undefined : holi.error)

  return (
    <div className="flex flex-col gap-6">
      {unread === undefined || edited ? (
        <>
          {problem !== undefined && (
            <p role="alert" className="text-sm text-destructive">
              {runRuleReasonText(problem)}
            </p>
          )}
          <Definition holi={read} {...fields} />
        </>
      ) : (
        <FaultyFileNotice
          title="Faulty Holi file"
          file={unread}
          reason={runRuleReasonText(holi.error ?? '')}
          onOpen={() => {
            close(null)
            openFile(unread.path)
          }}
        />
      )}
      {unread?.fix === 'file' && (
        <Button size="xs" variant="secondary" onClick={() => void reload()}>
          Check again
        </Button>
      )}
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
            removing ? (
              <div className="flex items-center gap-1">
                <Button size="xs" variant="ghost" onClick={() => setRemoving(false)}>
                  Cancel
                </Button>
                <Button
                  size="xs"
                  variant="destructive"
                  onClick={() => {
                    if (remote === null) return
                    const path = holi.path
                    const link = holi.link === true
                    void holiCap.remove(remote, { holi: path, link }).then(
                      () => {
                        if (settings?.remote === remote && settings.path === path) close(null)
                      },
                      (err: unknown) => {
                        if (settings?.remote === remote && settings.path === path) {
                          onError(failed(err).message)
                        }
                      },
                    )
                  }}
                >
                  Remove
                </Button>
              </div>
            ) : (
              <Button size="xs" variant="ghost" onClick={() => setRemoving(true)}>
                Remove…
              </Button>
            )
          }
        />
      </Group>
    </div>
  )
}
