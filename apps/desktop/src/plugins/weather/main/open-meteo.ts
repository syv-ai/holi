/**
 * The weather where the person is, from Open-Meteo (open-meteo.com): free,
 * without a key, and told nothing but a place name and its coordinates.
 * The geocoder turns the name into coordinates, the forecast says the
 * weather now and the sunrises and sunsets around it.
 *
 * No `electron` import: this loads under plain Node in the tests.
 */
import { FRESH_MS, skyOfCode, type SunDay, type WeatherNow } from '../shared/weather'

const GEOCODER = 'https://geocoding-api.open-meteo.com/v1/search'
const FORECAST = 'https://api.open-meteo.com/v1/forecast'
/** How long one request may take before it counts as down. */
const TIMEOUT_MS = 10_000

export type Fetch = (url: string, init: { signal: AbortSignal }) => Promise<Response>

/** Why the weather could not be read, said to the person. */
export class WeatherError extends Error {}

interface Place {
  name: string
  latitude: number
  longitude: number
}

async function getJson(fetchImpl: Fetch, url: string): Promise<unknown> {
  let res: Response
  try {
    res = await fetchImpl(url, { signal: AbortSignal.timeout(TIMEOUT_MS) })
  } catch {
    throw new WeatherError('Open-Meteo could not be reached')
  }
  if (!res.ok) throw new WeatherError(`Open-Meteo answered ${res.status}`)
  return res.json()
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** The first place the geocoder finds by `name`. */
async function findPlace(fetchImpl: Fetch, name: string): Promise<Place> {
  const url = `${GEOCODER}?${new URLSearchParams({ name, count: '1', format: 'json' })}`
  const body = await getJson(fetchImpl, url)
  const first = isObject(body) && Array.isArray(body.results) ? body.results[0] : undefined
  if (
    !isObject(first) ||
    typeof first.name !== 'string' ||
    !isNumber(first.latitude) ||
    !isNumber(first.longitude)
  ) {
    throw new WeatherError(`No place called ${name} was found`)
  }
  return { name: first.name, latitude: first.latitude, longitude: first.longitude }
}

/** The weather at `place` now, read at `now`. */
async function forecastAt(fetchImpl: Fetch, place: Place, now: number): Promise<WeatherNow> {
  const query = new URLSearchParams({
    latitude: String(place.latitude),
    longitude: String(place.longitude),
    current: 'weather_code,is_day',
    daily: 'sunrise,sunset',
    timeformat: 'unixtime',
    timezone: 'auto',
    past_days: '1',
    forecast_days: '2',
  })
  const body = await getJson(fetchImpl, `${FORECAST}?${query}`)
  const current = isObject(body) ? body.current : undefined
  if (!isObject(current) || !isNumber(current.weather_code)) {
    throw new WeatherError('Open-Meteo sent no weather')
  }
  const daily = isObject(body) ? body.daily : undefined
  const rises = isObject(daily) && Array.isArray(daily.sunrise) ? daily.sunrise : []
  const sets = isObject(daily) && Array.isArray(daily.sunset) ? daily.sunset : []
  const sun: SunDay[] = []
  rises.forEach((rise, i) => {
    const set = sets[i]
    // A day the sun neither rises nor sets on comes as nothing, or as one
    // time for both: there is no day to be inside of.
    if (isNumber(rise) && isNumber(set) && set > rise)
      sun.push({ rise: rise * 1000, set: set * 1000 })
  })
  return {
    place: place.name,
    sky: skyOfCode(current.weather_code),
    isDay: current.is_day === 1,
    sun,
    at: now,
  }
}

/**
 * The weather by place name, read at most once per `FRESH_MS` for one place,
 * and one request at a time per place: every tab's backdrop asks, and the
 * service is free because few ask often.
 */
export function createWeatherSource(deps: { fetch: Fetch; now?: () => number }) {
  const now = deps.now ?? Date.now
  const places = new Map<string, Promise<Place>>()
  const readings = new Map<string, Promise<WeatherNow>>()

  const placeOf = (name: string) => {
    const key = name.toLowerCase()
    let found = places.get(key)
    if (found === undefined) {
      found = findPlace(deps.fetch, name)
      // A failed lookup is asked again next time, not remembered.
      found.catch(() => places.delete(key))
      places.set(key, found)
    }
    return found
  }

  return {
    async now(name: string): Promise<WeatherNow> {
      const key = name.toLowerCase()
      const held = readings.get(key)
      if (held !== undefined) {
        const reading = await held.catch(() => null)
        if (reading !== null && now() - reading.at < FRESH_MS) return reading
        if (readings.get(key) !== held) return this.now(name)
      }
      const next = placeOf(name).then((place) => forecastAt(deps.fetch, place, now()))
      readings.set(key, next)
      next.catch(() => {
        if (readings.get(key) === next) readings.delete(key)
      })
      return next
    },
  }
}

export type WeatherSource = ReturnType<typeof createWeatherSource>
