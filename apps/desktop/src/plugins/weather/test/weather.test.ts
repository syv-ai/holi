/**
 * Weather mood: which landscape a forecast asks for, when the night comes,
 * reading Open-Meteo, and `weather.now`.
 */
import { describe, expect, it } from 'vitest'
import type { CapabilityContext } from '../../../main/capabilities/registry'
import { weatherCapabilities } from '../main/capabilities'
import { createWeatherSource, type Fetch } from '../main/open-meteo'
import {
  cityOfTimeZone,
  fallbackMood,
  FRESH_MS,
  moodAt,
  skyOfCode,
  type WeatherNow,
} from '../shared/weather'

const H = 3_600_000
const DAY0 = Date.parse('2026-11-05T00:00:00Z')
/** Sunrise at 07:00 and sunset at 16:00 UTC, yesterday, today and tomorrow. */
const SUN = [-1, 0, 1].map((d) => ({
  rise: DAY0 + d * 24 * H + 7 * H,
  set: DAY0 + d * 24 * H + 16 * H,
}))
const reading = (over: Partial<WeatherNow> = {}): WeatherNow => ({
  place: 'Aarhus',
  sky: 'rainy',
  isDay: true,
  sun: SUN,
  at: DAY0,
  ...over,
})

describe('the sky of a weather code', () => {
  it('reads clear to partly cloudy as sunny, overcast and fog as cloudy', () => {
    expect([0, 1, 2].map(skyOfCode)).toEqual(['sunny', 'sunny', 'sunny'])
    expect([3, 45, 48].map(skyOfCode)).toEqual(['cloudy', 'cloudy', 'cloudy'])
  })
  it('reads drizzle, rain, showers and thunder as rainy, and snow as snowing', () => {
    expect([51, 57, 61, 67, 80, 82, 95, 99].every((c) => skyOfCode(c) === 'rainy')).toBe(true)
    expect([71, 75, 77, 85, 86].every((c) => skyOfCode(c) === 'snowing')).toBe(true)
  })
  it('reads a code outside the table as cloudy', () => {
    expect(skyOfCode(30)).toBe('cloudy')
  })
})

describe('the night', () => {
  it('comes at sunset and goes at sunrise, whatever the sky', () => {
    expect(moodAt(reading(), DAY0 + 12 * H)).toBe('rainy')
    expect(moodAt(reading(), DAY0 + 16 * H)).toBe('night')
    expect(moodAt(reading(), DAY0 + 2 * H)).toBe('night')
    expect(moodAt(reading(), DAY0 + 7 * H)).toBe('rainy')
  })
  it('follows the forecast when the days hold no sunrise', () => {
    expect(moodAt(reading({ sun: [], isDay: false }), DAY0 + 12 * H)).toBe('night')
    expect(moodAt(reading({ sun: [], isDay: true }), DAY0 + 2 * H)).toBe('rainy')
  })
  it('without a forecast, guesses by the clock', () => {
    expect(fallbackMood(new Date(2026, 10, 5, 12))).toBe('sunny')
    expect(fallbackMood(new Date(2026, 10, 5, 21))).toBe('night')
  })
})

describe('the place', () => {
  it('is the city of the time zone', () => {
    expect(cityOfTimeZone('Europe/Copenhagen')).toBe('Copenhagen')
    expect(cityOfTimeZone('America/Argentina/Buenos_Aires')).toBe('Buenos Aires')
    expect(cityOfTimeZone('UTC')).toBeNull()
    expect(cityOfTimeZone('Etc/GMT+2')).toBeNull()
  })
})

/** Open-Meteo, faked: the geocoder and the forecast, each request recorded. */
function openMeteo(opts: { code?: number; places?: unknown[]; down?: boolean } = {}) {
  const seen: string[] = []
  const fetch: Fetch = async (url) => {
    seen.push(url)
    if (opts.down) throw new TypeError('fetch failed')
    const body = url.includes('geocoding')
      ? { results: opts.places ?? [{ name: 'Aarhus', latitude: 56.16, longitude: 10.21 }] }
      : {
          current: { weather_code: opts.code ?? 61, is_day: 1 },
          daily: {
            sunrise: [...SUN.map((d) => d.rise / 1000)],
            // A day the sun does not set on comes with one time for both.
            sunset: [...SUN.slice(0, 2).map((d) => d.set / 1000), SUN[2]!.rise / 1000],
          },
        }
    return new Response(JSON.stringify(body), { status: 200 })
  }
  return { fetch, seen }
}

describe('reading Open-Meteo', () => {
  it('finds the place, then reads its weather and its sunrises and sunsets', async () => {
    const api = openMeteo({ code: 73 })
    const source = createWeatherSource({ fetch: api.fetch, now: () => DAY0 })
    const now = await source.now('Aarhus')
    expect(now).toMatchObject({ place: 'Aarhus', sky: 'snowing', isDay: true, at: DAY0 })
    expect(now.sun).toEqual(SUN.slice(0, 2))
    expect(api.seen[0]).toContain('name=Aarhus')
    expect(api.seen[1]).toContain('latitude=56.16')
    expect(api.seen[1]).toContain('timeformat=unixtime')
  })

  it('asks again only once a reading is stale', async () => {
    let clock = DAY0
    const api = openMeteo()
    const source = createWeatherSource({ fetch: api.fetch, now: () => clock })
    await Promise.all([source.now('Aarhus'), source.now('aarhus')])
    expect(api.seen).toHaveLength(2)
    clock += FRESH_MS - 1
    await source.now('Aarhus')
    expect(api.seen).toHaveLength(2)
    clock += 1
    await source.now('Aarhus')
    // The place is remembered; only the forecast is asked again.
    expect(api.seen).toHaveLength(3)
  })

  it('says when there is no such place, or no service', async () => {
    const nowhere = createWeatherSource({ fetch: openMeteo({ places: [] }).fetch })
    await expect(nowhere.now('Atlantis')).rejects.toThrow('No place called Atlantis')
    const down = createWeatherSource({ fetch: openMeteo({ down: true }).fetch })
    await expect(down.now('Aarhus')).rejects.toThrow('could not be reached')
  })
})

describe('weather.now', () => {
  const ctx = { remote: 'o/r', root: '/v', bundle: null } as unknown as CapabilityContext
  const table = (opts: { zone?: string; down?: boolean; at?: number } = {}) => {
    const api = openMeteo({ down: opts.down })
    const caps = weatherCapabilities({
      source: createWeatherSource({ fetch: api.fetch, now: () => DAY0 }),
      timeZone: () => opts.zone ?? 'Europe/Copenhagen',
      now: () => opts.at ?? DAY0 + 12 * H,
    })
    return { now: caps['weather.now'], seen: api.seen }
  }

  it('reads the named place, else the time zone’s city, with the landscape for now', async () => {
    const named = table()
    const answer = await named.now.run(ctx, named.now.params({ place: ' Aarhus ' }))
    expect(answer.mood).toBe('rainy')
    expect(named.seen[0]).toContain('name=Aarhus')

    const zoned = table({ at: DAY0 + 20 * H })
    expect((await zoned.now.run(ctx, zoned.now.params({}))).mood).toBe('night')
    expect(zoned.seen[0]).toContain('name=Copenhagen')
  })

  it('refuses a zone with no city, and says when the service is down', async () => {
    const utc = table({ zone: 'UTC' })
    await expect(utc.now.run(ctx, utc.now.params({}))).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    })
    const down = table({ down: true })
    await expect(down.now.run(ctx, down.now.params({}))).rejects.toMatchObject({
      code: 'UNAVAILABLE',
    })
  })
})
