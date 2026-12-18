import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { VAULT_SETTINGS, type VaultSettingKey } from '@holi/shared'
import { SettingOrigin } from './setting-origin'

import { cn } from '@/lib/cn'
import { IconTile } from '@/components/ui/icon-tile'
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
  FieldTitle,
} from '@/components/ui/field'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'

const ROW_COLUMNS = {
  '--settings-row-columns': 'minmax(0,clamp(15.5rem,43%,17.8rem)) minmax(0,1fr)',
} as CSSProperties

export function SettingsGroup({
  title,
  description,
  action,
  children,
  footer,
}: {
  title: string
  description?: ReactNode
  action?: ReactNode
  children: ReactNode
  footer?: ReactNode
}) {
  return (
    <section className="flex flex-col gap-2">
      <header className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 className="text-sm font-semibold">{title}</h2>
          {description ? <p className="type-label">{description}</p> : null}
        </div>
        {action ? <div className="shrink-0">{action}</div> : null}
      </header>
      <div className="divide-border flex flex-col divide-y border-y">{children}</div>
      {footer ? <footer className="flex justify-end gap-2">{footer}</footer> : null}
    </section>
  )
}

export function SettingsFieldRow({
  title,
  description,
  htmlFor,
  children,
  titleAddon,
  mark,
  align = 'center',
  settingKey,
  flag,
}: {
  settingKey?: VaultSettingKey
  flag?: string
  title: ReactNode
  description?: ReactNode
  htmlFor?: string
  children?: ReactNode
  titleAddon?: ReactNode
  mark?: ReactNode
  align?: 'center' | 'start'
}) {
  const text = (
    <FieldContent>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {htmlFor ? (
          <FieldLabel htmlFor={htmlFor}>{title}</FieldLabel>
        ) : (
          <FieldTitle>{title}</FieldTitle>
        )}
        {titleAddon}
      </div>
      {description ? <FieldDescription>{description}</FieldDescription> : null}
    </FieldContent>
  )
  return (
    <Field>
      <div
        className={cn(
          'grid gap-y-2.5 py-3 md:grid-cols-(--settings-row-columns) md:gap-x-7',
          align === 'start' ? 'md:items-start' : 'md:items-center',
        )}
        style={ROW_COLUMNS}
      >
        {mark ? (
          <div className="flex min-w-0 items-start gap-3">
            <IconTile>{mark}</IconTile>
            {text}
          </div>
        ) : (
          text
        )}
        <FieldContent className="w-full min-w-0 md:items-end">
          {children}
          {settingKey === undefined ? null : <SettingOrigin settingKey={settingKey} flag={flag} />}
        </FieldContent>
      </div>
    </Field>
  )
}

export function SettingsRowsLoading({ rows = 2, label }: { rows?: number; label: string }) {
  return (
    <div role="status" aria-label={label} className="flex flex-col">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="flex items-center justify-between gap-6 py-3">
          <div className="flex flex-1 flex-col gap-1.5">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-3 w-56" />
          </div>
          <Skeleton className="h-7 w-24" />
        </div>
      ))}
    </div>
  )
}

export type Choice<TValue extends string> = {
  value: TValue
  label: string
  icon?: ReactNode
}

export function choiceSetting<TValue extends string>(
  key: VaultSettingKey,
): { title: string; description: string; choices: readonly Choice<TValue>[] } {
  const setting = VAULT_SETTINGS.find((s) => s.key === key)
  const options = setting?.type.kind === 'enum' ? setting.type.options : []
  return {
    title: setting?.label ?? key,
    description: setting?.explanation ?? '',
    choices: options.map((o) => ({ value: o.value as TValue, label: o.label })),
  }
}

export function Segmented<TValue extends string>({
  label,
  value,
  choices,
  onChange,
}: {
  label: string
  value: TValue
  choices: readonly Choice<TValue>[]
  onChange: (value: TValue) => void
}) {
  return (
    <ToggleGroup
      type="single"
      value={value}
      onValueChange={(next) => next && onChange(next as TValue)}
      variant="outline"
      spacing={0}
      size="sm"
      aria-label={label}
    >
      {choices.map((choice) => (
        <ToggleGroupItem key={choice.value} value={choice.value} aria-label={choice.label}>
          {choice.icon}
          {choice.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}

export function OptionSelect<TValue extends string>({
  id,
  label,
  value,
  choices,
  onChange,
  visible = true,
}: {
  id: string
  label: string
  value: TValue
  choices: readonly Choice<TValue>[]
  onChange: (value: TValue) => void
  visible?: boolean
}) {
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!visible) setOpen(false)
  }, [visible])

  return (
    <Select
      open={visible && open}
      onOpenChange={setOpen}
      value={value}
      onValueChange={(next) => next && onChange(next as TValue)}
    >
      <SelectTrigger id={id} aria-label={label} className="w-full md:w-48">
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper">
        <SelectGroup>
          {choices.map((choice) => (
            <SelectItem key={choice.value} value={choice.value}>
              {choice.label}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  )
}
