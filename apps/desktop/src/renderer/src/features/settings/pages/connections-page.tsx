import { useAtomValue, useSetAtom } from 'jotai'

import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs'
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

  const first = providers.find(({ plugin }) => runningIds.has(plugin.info.id)) ?? providers[0]
  if (!first) return <p className="type-label">No providers installed.</p>
  return (
    <Tabs key={remote} defaultValue={first.section.id}>
      <TabsList aria-label="Provider">
        {providers.map(({ plugin, section }) => (
          <TabsTrigger key={section.id} value={section.id}>
            {plugin.info.label}
            {!runningIds.has(plugin.info.id) && ' · Off'}
          </TabsTrigger>
        ))}
      </TabsList>
      {providers.map(({ plugin, section }) => (
        <TabsContent key={section.id} value={section.id}>
          <ProviderSection
            remote={remote}
            visible={visible}
            section={section}
            provider={plugin.info.label}
            enabled={runningIds.has(plugin.info.id)}
            onManage={() => selectSection('plugins')}
          />
        </TabsContent>
      ))}
    </Tabs>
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
