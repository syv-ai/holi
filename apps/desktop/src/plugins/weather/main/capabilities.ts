/**
 * Weather mood's capabilities (docs/features/weather.md): the weather where
 * the person is, for the start page's backdrop and the agent's
 * `holi weather now`.
 *
 * No `electron` import: this loads under plain Node in the tests.
 */
import {
  cap,
  CapabilityError,
  optionalStringParam,
  paramsObject,
  type CapabilityTable,
} from '../../../main/plugin-api'
import { cityOfTimeZone, moodAt, type Mood, type WeatherNow } from '../shared/weather'
import { WeatherError, type WeatherSource } from './open-meteo'

export const WEATHER_NAMESPACES = ['weather'] as const

export interface WeatherCapabilityDeps {
  source: WeatherSource
  /** This machine's IANA time zone, whose city is the place when none is named. */
  timeZone(): string
  now?: () => number
}

/** What `weather.now` answers: the reading, and the landscape it asks for now. */
export interface WeatherAnswer extends WeatherNow {
  mood: Mood
}

export function weatherCapabilities(deps: WeatherCapabilityDeps) {
  const now = deps.now ?? Date.now
  return {
    'weather.now': cap({
      doors: ['ui', 'cli'],
      cli: {
        args: ['place?'],
        summary: 'the weather where you are, and whether the sun is down',
      },
      params: (raw) => {
        const place = optionalStringParam(paramsObject(raw), 'place')?.trim() ?? ''
        if (place.length > 100)
          throw new CapabilityError('BAD_REQUEST', 'that place name is too long')
        return { place }
      },
      run: async (_ctx, { place }): Promise<WeatherAnswer> => {
        const name = place !== '' ? place : cityOfTimeZone(deps.timeZone())
        if (name === null) {
          throw new CapabilityError(
            'BAD_REQUEST',
            'this machine’s time zone names no city',
            'Name a place in Settings, under Weather mood.',
          )
        }
        try {
          const reading = await deps.source.now(name)
          return { ...reading, mood: moodAt(reading, now()) }
        } catch (error) {
          if (error instanceof WeatherError) throw new CapabilityError('UNAVAILABLE', error.message)
          throw error
        }
      },
    }),
  } satisfies CapabilityTable
}

export type WeatherCapabilities = ReturnType<typeof weatherCapabilities>
