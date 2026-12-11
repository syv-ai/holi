import {
  optionalPlugins,
  pluginLabels,
  resolvePlugins,
  type PluginInfo,
  type PluginSettings,
} from '@holi/shared'
import { useAtomValue } from 'jotai'
import { installedPluginsAtom } from '@/state/plugins'
import { OptionCard } from '@/composites/option-card'
import { pluginMark } from '@/composites/marks'
import { Badge } from '@/components/ui/badge'

interface Props {
  plugins: PluginSettings
  onChange: (info: PluginInfo, on: boolean) => void
}

export function PluginsAct({ plugins, onChange }: Props) {
  const infos = useAtomValue(installedPluginsAtom).map((p) => p.info)
  const { running: on, status } = resolvePlugins(plugins, infos)
  return (
    <div className="obrit-cards grid w-full grid-cols-1 gap-3 sm:grid-cols-2">
      {optionalPlugins(infos).map((info) => {
        const running = on.has(info.id)
        const st = status.get(info.id)
        const needs = st?.kind === 'needs' ? st.missing : []
        return (
          <OptionCard
            key={info.id}
            data-plugin={info.id}
            className="sm:last:odd:col-span-2"
            mark={pluginMark(info.id)}
            title={info.label}
            badge={
              !info.default && (
                <Badge variant="secondary" radius="full">
                  Optional
                </Badge>
              )
            }
            description={info.description}
            note={
              needs.length > 0
                ? `Needs ${pluginLabels(needs, infos)}`
                : !running && info.whenOff !== undefined
                  ? `Off: ${info.whenOff}`
                  : undefined
            }
            checked={running}
            disabled={needs.length > 0}
            onCheckedChange={(next) => onChange(info, next)}
          />
        )
      })}
    </div>
  )
}
