import { useAtomValue } from 'jotai'
import { useContext } from 'react'
import { VAULT_SETTINGS, VAULT_SETTING_DEFAULTS, type VaultSettingKey } from '@holi/shared'
import { Button } from '@/components/ui/button'
import { activeVaultSettingsAtom } from '@/state/settings'
import { SettingsLayerContext } from './settings-layer-context'
import { useSettingsWrite } from './use-vault-settings'

export function SettingOrigin({
  settingKey,
  flag,
}: {
  settingKey: VaultSettingKey
  flag?: string
}) {
  const target = useContext(SettingsLayerContext)
  const settings = useAtomValue(activeVaultSettingsAtom)
  const write = useSettingsWrite()
  const layers = settings?.appSettingsLayers
  if (target === null || settings === null || layers === undefined) return null
  const descriptor = VAULT_SETTINGS.find((setting) => setting.key === settingKey)!
  const part = (value: unknown) =>
    flag === undefined ? value : (value as Record<string, unknown> | undefined)?.[flag]
  const format = (value: unknown) => {
    if (value === undefined) return 'Not set'
    if (typeof value === 'boolean') return value ? 'On' : 'Off'
    if (descriptor.type.kind === 'enum' || descriptor.type.kind === 'number') {
      return (
        descriptor.type.options.find((option) => option.value === value)?.label ?? String(value)
      )
    }
    return String(value)
  }
  const vault = part(layers.committed[settingKey])
  const local = part(layers.local[settingKey])
  const current = part(settings[settingKey])
  const unknown = settingKey === 'agentProvider' && settings.defaultAgentFault !== undefined
  const source =
    flag === undefined
      ? layers.sources[settingKey]
      : local !== undefined
        ? 'local'
        : vault !== undefined
          ? 'committed'
          : 'default'
  const presence = layers.present[target][settingKey]
  const present =
    flag === undefined
      ? presence !== undefined
      : presence === true || presence?.includes(flag) === true
  const invalidBlock = flag !== undefined && presence === true
  const hasSaved = (to: 'committed' | 'local') => {
    const saved = layers.present[to][settingKey]
    return flag === undefined
      ? saved !== undefined
      : saved === true || saved?.includes(flag) === true
  }
  const answer = part(target === 'local' ? layers.local[settingKey] : layers.committed[settingKey])
  return (
    <div
      className="flex flex-col items-start gap-1 md:items-end"
      aria-label={target === 'local' ? 'Your setting source' : 'Vault setting source'}
    >
      <span className="type-caption">
        Vault: {vault === undefined && hasSaved('committed') ? 'Invalid' : format(vault)} · Yours:{' '}
        {local === undefined && hasSaved('local') ? 'Invalid' : format(local)}
      </span>
      <span className="type-caption">
        Applies:{' '}
        {unknown
          ? 'Unknown'
          : `${format(current)} · ${source === 'local' ? 'Your override' : source === 'committed' ? 'Vault' : 'Holi default'}`}
      </span>
      <Button
        variant="ghost"
        size="sm"
        disabled={!present}
        type="button"
        onClick={() =>
          void write(
            settingKey,
            flag === undefined || invalidBlock ? null : { [flag]: null },
            target,
          )
        }
      >
        {invalidBlock
          ? 'Reset invalid commit settings'
          : target === 'local'
            ? 'Reset override'
            : 'Reset vault value'}
      </Button>
      {present && answer === undefined ? (
        <span className="type-caption" role="status">
          The saved answer is invalid. Reset it to inherit.
        </span>
      ) : null}
      {flag === undefined && vault === undefined ? (
        <span className="sr-only">Holi default: {format(VAULT_SETTING_DEFAULTS[settingKey])}</span>
      ) : null}
    </div>
  )
}
