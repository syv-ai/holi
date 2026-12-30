import type { ProviderOperationError, ProviderServiceKind } from '@holi/shared'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { communications } from './service-cap'
import { RecoveryNotice } from './recovery-notice'

type Services = Awaited<ReturnType<typeof communications.list>>
type Selection = Awaited<ReturnType<typeof communications.selections>>

type Props = {
  services: Services
  selections: Selection
  availability: Partial<Record<ProviderServiceKind, ProviderOperationError>>
  choose: (kind: ProviderServiceKind, service: Services[number] | null) => void
  retry: () => void
  busy: boolean
}

const kinds: readonly { kind: ProviderServiceKind; label: string }[] = [
  { kind: 'mail', label: 'Mail' },
  { kind: 'calendar', label: 'Calendar' },
  { kind: 'contacts', label: 'Contacts' },
]

function serviceKey(service: NonNullable<Selection[ProviderServiceKind]>): string {
  return JSON.stringify([service.provider, service.account, service.bindingId ?? null])
}

function serviceLabel(service: Services[number], duplicates: boolean): string {
  const name = service.label || service.account
  return duplicates
    ? `${name} · ${service.provider} (${service.account.slice(-8)})`
    : `${name} · ${service.provider}`
}

export function AccountSettings({
  services,
  selections,
  availability,
  choose,
  retry,
  busy,
}: Props) {
  return (
    <div className="grid gap-2">
      {kinds.map(({ kind, label }) => {
        const options = services.filter((service) => service.kind === kind)
        const counts = new Map<string, number>()
        for (const service of options) {
          const name = service.label || service.account
          counts.set(name, (counts.get(name) ?? 0) + 1)
        }
        const selection = selections[kind]
        const value = selection
          ? serviceKey(selection)
          : selection === undefined && kind === 'contacts'
            ? 'matching'
            : '__none__'
        const unavailable = selection && !options.some((service) => serviceKey(service) === value)
        return (
          <div key={kind} className="grid gap-2">
            <label className="flex min-w-0 items-center justify-between gap-3">
              <span className="type-label">{label}</span>
              <Select
                value={value}
                disabled={busy}
                onValueChange={(selected) => {
                  const service = options.find((option) => serviceKey(option) === selected)
                  choose(kind, selected === '__none__' ? null : (service ?? null))
                }}
              >
                <SelectTrigger size="sm" aria-label={label}>
                  <span className="max-w-64 truncate">
                    <SelectValue />
                  </span>
                </SelectTrigger>
                <SelectContent>
                  {value === 'matching' && (
                    <SelectItem disabled value="matching">
                      Matching account
                    </SelectItem>
                  )}
                  <SelectItem value="__none__">None</SelectItem>
                  {unavailable && (
                    <SelectItem disabled value={value}>
                      Unavailable account · {selection.provider} ({selection.account.slice(-8)})
                    </SelectItem>
                  )}
                  {options.map((service) => (
                    <SelectItem key={serviceKey(service)} value={serviceKey(service)}>
                      {serviceLabel(
                        service,
                        (counts.get(service.label || service.account) ?? 0) > 1,
                      )}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </label>
            {availability[kind] && (
              <RecoveryNotice
                error={availability[kind]}
                operation={label.toLowerCase()}
                retry={retry}
              />
            )}
          </div>
        )
      })}
    </div>
  )
}
