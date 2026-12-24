import { toast } from '@/plugin-api'
import { SettingsList, SettingsRow } from '@/composites/settings-ui'
import { Switch } from '@/components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { GOOGLE_INFO } from '../../info'
import type { TimeFormat } from './calendar-format'
import { useTimeFormat, useWeekNumbers, writeCalendarSetting } from './calendar-settings'

const setting = (key: string) => GOOGLE_INFO.settings!.find((s) => s.key === key)!

const CLOCK = setting('timeFormat')
const WEEKS = setting('weekNumbers')
const CLOCKS = CLOCK.type.kind === 'enum' ? CLOCK.type.options : []

export function CalendarSettingsSection({ remote }: { remote: string }): React.JSX.Element {
  const clock = useTimeFormat()
  const weekNumbers = useWeekNumbers()

  const write = (key: 'timeFormat' | 'weekNumbers', value: TimeFormat | boolean) => {
    writeCalendarSetting(remote, key, value)
      .then((warnings) => {
        if (warnings.length > 0) {
          toast.error('That setting did not stick.', { description: warnings.join(' ') })
        }
      })
      .catch((error: unknown) => {
        toast.error("Couldn't save the setting.", {
          description:
            error instanceof Error ? error.message : 'The settings file could not be written.',
        })
      })
  }

  return (
    <SettingsList>
      <SettingsRow
        label={CLOCK.label}
        description={CLOCK.explanation}
        control={
          <ToggleGroup
            type="single"
            aria-label={CLOCK.label}
            variant="outline"
            spacing={0}
            size="sm"
            value={clock}
            onValueChange={(next) => next !== '' && write('timeFormat', next as TimeFormat)}
          >
            {CLOCKS.map((option) => (
              <ToggleGroupItem key={String(option.value)} value={String(option.value)}>
                {option.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        }
      />
      <SettingsRow
        label={WEEKS.label}
        description={WEEKS.explanation}
        control={
          <Switch
            aria-label={WEEKS.label}
            checked={weekNumbers}
            onCheckedChange={(on) => write('weekNumbers', on)}
          />
        }
      />
    </SettingsList>
  )
}
