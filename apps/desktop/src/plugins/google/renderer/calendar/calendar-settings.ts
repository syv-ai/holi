import type { Locale } from 'date-fns'
import { enUS } from 'date-fns/locale/en-US'
import { usePluginSetting } from '@/plugin-api'
import { writeGoogleCalendarSettings } from '../google-cap'
import { GOOGLE_INFO } from '../../info'
import { WEEK_STARTS_ON, type TimeFormat } from './calendar-format'

export const useTimeFormat = (): TimeFormat =>
  usePluginSetting(GOOGLE_INFO, 'timeFormat') === '12h' ? '12h' : '24h'

export const useWeekNumbers = (): boolean => usePluginSetting(GOOGLE_INFO, 'weekNumbers') !== false

export async function writeCalendarSetting(
  remote: string,
  key: 'timeFormat' | 'weekNumbers',
  value: TimeFormat | boolean,
): Promise<string[]> {
  const target = GOOGLE_INFO.settings?.find((s) => s.key === key)?.target ?? 'committed'
  const patch = JSON.stringify({ [GOOGLE_INFO.id]: { [key]: value } })
  const result = await writeGoogleCalendarSettings({
    remote,
    ...(target === 'committed' ? { committedJson: patch } : { localJson: patch }),
  })
  return result.warnings
}

export const CLOCK_FORMATS = {
  '24h': { timeGutter: 'HH:mm', timeGutterMinute: 'HH:mm', eventTime: 'HH:mm' },
  '12h': { timeGutter: 'h a', timeGutterMinute: 'h:mm a', eventTime: 'h:mm a' },
} as const satisfies Record<TimeFormat, Record<string, string>>

export const ISO_WEEK_LOCALE: Locale = {
  ...enUS,
  options: { ...enUS.options, weekStartsOn: WEEK_STARTS_ON, firstWeekContainsDate: 4 },
}
