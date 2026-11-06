/**
 * Weather mood's rules (docs/features/weather.md), for both of its sides:
 * which of the five landscapes a forecast asks for, and when it is night.
 *
 * Pure and browser-safe.
 */

/** The four skies a forecast can have, each with its landscape. */
export type Sky = 'sunny' | 'cloudy' | 'snowing' | 'rainy'
/** What the backdrop draws: a sky by day, the night after sunset. */
export type Mood = Sky | 'night'

/** How long a reading is used again before the forecast is asked anew: the
 *  weather changes slower than this, and the service is free because few ask
 *  often. */
export const FRESH_MS = 15 * 60_000

export const MOODS: readonly Mood[] = ['sunny', 'cloudy', 'snowing', 'rainy', 'night']

/**
 * The sky of a WMO weather code, as Open-Meteo reports it: clear to partly
 * cloudy is sunny; overcast and fog are cloudy; drizzle, rain, showers and
 * thunder are rainy; snow, snow grains and snow showers are snowing. A code
 * outside the table is cloudy, the quietest of them.
 */
export function skyOfCode(code: number): Sky {
  if (code <= 2) return 'sunny'
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snowing'
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82) || code >= 95) return 'rainy'
  return 'cloudy'
}

/** One day's sunrise and sunset, epoch ms. */
export interface SunDay {
  rise: number
  set: number
}

/** What main tells the backdrop about the weather where the person is. */
export interface WeatherNow {
  /** The place it is for, as the geocoder names it. */
  place: string
  sky: Sky
  /** Whether it is day there now, by the forecast: what counts when the days
   *  hold no sunrise to go by (the polar night and midnight sun). */
  isDay: boolean
  /** Yesterday, today and tomorrow, in order, with any day the sun neither
   *  rises nor sets on left out. */
  sun: readonly SunDay[]
  /** When it was read, epoch ms. */
  at: number
}

/** Whether `now` falls between a sunrise and its sunset, or, with no days to
 *  go by, what the forecast said. */
function isDayAt(weather: WeatherNow, now: number): boolean {
  if (weather.sun.length === 0) return weather.isDay
  return weather.sun.some((day) => day.rise <= now && now < day.set)
}

/** The landscape for `now`: the night from sunset to sunrise, whatever the
 *  sky, and the sky's own by day. */
export function moodAt(weather: WeatherNow, now: number): Mood {
  return isDayAt(weather, now) ? weather.sky : 'night'
}

/**
 * The landscape when no forecast could be read (offline, or the service
 * down): sunny from seven to seven by this machine's clock, the night
 * otherwise. A guess, so the backdrop still turns at dark.
 */
export function fallbackMood(now: Date): Mood {
  const hour = now.getHours()
  return hour >= 7 && hour < 19 ? 'sunny' : 'night'
}

/**
 * The place the weather is read for when the setting names none: the city
 * of an IANA time zone (`Europe/Copenhagen` is Copenhagen,
 * `America/Argentina/Buenos_Aires` is Buenos Aires). Null for a zone that
 * names no city (`UTC`, `Etc/GMT+2`).
 */
export function cityOfTimeZone(zone: string): string | null {
  const parts = zone.split('/')
  if (parts.length < 2 || parts[0] === 'Etc') return null
  const city = parts[parts.length - 1]!.replaceAll('_', ' ').trim()
  return city === '' ? null : city
}
