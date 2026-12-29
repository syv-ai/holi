import { useAtomValue, useSetAtom } from 'jotai'

import { Button } from '@/components/ui/button'
import { SettingsGroup } from '@/features/settings/settings-kit'
import { settingsSectionAtom } from '@/state/settings-section'
import { installedPluginsAtom, runningPluginsAtom } from '@/state/plugins'
import type { SettingsSection } from '@/state/plugin-types'

export function ConnectionsPage({ remote, visible }: { remote: string; visible?: boolean }) {
  const installed = useAtomValue(installedPluginsAtom)
  const runningIds = new Set(useAtomValue(runningPluginsAtom).map((plugin) => plugin.info.id))
  const selectSection = useSetAtom(settingsSectionAtom)
  const providers = installed.flatMap((plugin) =>
    (plugin.settingsSections ?? [])
      .filter((section) => section.within === 'connections')
      .map((section) => ({ plugin, section })),
  )

  return (
    <div className="flex flex-col gap-6">
      {providers.map(({ plugin, section }) => (
        <ProviderSection
          key={`${plugin.info.id}:${section.id}`}
          remote={remote}
          visible={visible}
          section={section}
          provider={plugin.info.label}
          enabled={runningIds.has(plugin.info.id)}
          onManage={() => selectSection('plugins')}
        />
      ))}
    </div>
  )
}

function ProviderSection({
  remote,
  visible,
  section,
  provider,
  enabled,
  onManage,
}: {
  remote: string
  visible?: boolean
  section: SettingsSection
  provider: string
  enabled: boolean
  onManage: () => void
}) {
  const Section = section.Component
  return (
    <SettingsGroup title={provider} description={section.description}>
      {enabled ? (
        <div className="px-4 py-3">
          <Section remote={remote} visible={visible} />
        </div>
      ) : (
        <div className="flex items-center justify-between gap-3 px-4 py-3">
          <p className="type-label">Off</p>
          <Button variant="quiet" size="sm" onClick={onManage}>
            Manage plugins
          </Button>
        </div>
      )}
    </SettingsGroup>
  )
}
