import {
  SETTINGS_FILE,
  VAULT_SETTING_DEFAULTS,
  resolvePlugins,
  knownTransforms,
  vaultSettingDescriptors,
  type PluginSettings,
  type VaultSettingDescriptor,
} from '@holi/shared'
import { useAtomValue } from 'jotai'
import {
  CalendarDays,
  GitCommitHorizontal,
  SlidersHorizontal,
  SunMoon,
  type LucideIcon,
} from 'lucide-react'
import { installedPluginsAtom } from '@/state/plugins'
import { SettingCard } from '@/composites/setting-card'
import { Badge } from '@/components/ui/badge'
import { Frame } from '@/components/ui/frame'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'

interface Props {
  settings: Record<string, unknown>
  onChange: (key: string, value: unknown) => void
}

const MARKS: Record<string, LucideIcon> = {
  dailyNotes: CalendarDays,
  hooks: GitCommitHorizontal,
  colorScheme: SunMoon,
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

function Row({
  descriptor,
  settings,
  onChange,
  owners,
}: {
  descriptor: VaultSettingDescriptor
  settings: Record<string, unknown>
  onChange: Props['onChange']
  owners: ReadonlyMap<string, string>
}) {
  const { key, label, explanation, control } = descriptor
  const value = settings[key] ?? descriptor.default
  const Mark = MARKS[key] ?? SlidersHorizontal
  const mark = <Mark aria-hidden className="size-5" />

  if (control.kind === 'toggle')
    return (
      <SettingCard
        mark={mark}
        title={label}
        description={explanation}
        data-setting={key}
        pressable
        control={
          <Switch
            checked={value === true}
            onCheckedChange={(next) => onChange(key, next === true)}
            aria-label={label}
          />
        }
      />
    )

  if (control.kind === 'choice') {
    const { options } = control
    return (
      <SettingCard mark={mark} title={label} description={explanation} data-setting={key}>
        <ToggleGroup
          type="single"
          size="sm"
          spacing={1}
          aria-label={label}
          value={String(options.findIndex((o) => same(o.value, value)))}
          onValueChange={(i) => {
            const option = options[Number(i)]
            if (i !== '' && option !== undefined) onChange(key, option.value)
          }}
          className="flex-wrap self-start"
        >
          {options.map((o, i) => (
            <ToggleGroupItem key={i} value={String(i)}>
              {o.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </SettingCard>
    )
  }

  const block = (value ?? {}) as Record<string, boolean>
  return (
    <SettingCard mark={mark} title={label} description={explanation} data-setting={key}>
      <div className="flex flex-col divide-y divide-border/60 rounded-lg border border-border/60">
        {control.kind === 'group' &&
          control.toggles.map((toggle) => {
            const owner = owners.get(toggle.key)
            return (
              <Label key={toggle.key} className="cursor-pointer leading-normal font-normal">
                <span className="flex w-full items-start gap-3 px-3 py-2.5">
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
                      {toggle.label}
                      {owner !== undefined && (
                        <Badge variant="secondary" radius="full">
                          {owner}
                        </Badge>
                      )}
                    </span>
                    <span className="type-caption">{toggle.explanation}</span>
                  </span>
                  <Switch
                    className="mt-0.5"
                    checked={block[toggle.key] === true}
                    onCheckedChange={(next) =>
                      onChange(key, { ...block, [toggle.key]: next === true })
                    }
                    aria-label={`${toggle.label}. ${toggle.explanation}`}
                  />
                </span>
              </Label>
            )
          })}
      </div>
    </SettingCard>
  )
}

export function VaultSettingsAct({ settings, onChange }: Props) {
  const infos = useAtomValue(installedPluginsAtom).map((p) => p.info)
  const { running: on } = resolvePlugins(
    (settings.plugins as PluginSettings | undefined) ?? VAULT_SETTING_DEFAULTS.plugins,
    infos,
  )
  const kept = infos.filter((info) => on.has(info.id))
  const asked = vaultSettingDescriptors(knownTransforms(kept)).filter((d) => d.askedAtBirth)
  const owners = new Map(
    kept.flatMap((info) => (info.transforms ?? []).map((t) => [t.name, info.label])),
  )
  return (
    <>
      <Frame stacked>
        {asked.map((descriptor) => (
          <Row
            key={descriptor.key}
            descriptor={descriptor}
            settings={settings}
            onChange={onChange}
            owners={owners}
          />
        ))}
      </Frame>
      {}
      <p className="type-caption">
        Change any of these later in Settings, or in{' '}
        <code className="font-mono">{SETTINGS_FILE}</code>.
      </p>
    </>
  )
}
