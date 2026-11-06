/**
 * Weather mood's main side (docs/features/weather.md): the `weather.*`
 * capabilities behind the start page's backdrop, reading Open-Meteo.
 */
import type { MainPlugin } from '../../../main/plugin-api'
import { WEATHER_INFO } from '../info'
import { WEATHER_NAMESPACES, weatherCapabilities } from './capabilities'
import { createWeatherSource } from './open-meteo'

/** One source for the machine, so a vault switch keeps what it has read. */
const source = createWeatherSource({ fetch: (url, init) => fetch(url, init) })

export const weatherMain: MainPlugin = {
  info: WEATHER_INFO,
  activate(ctx) {
    return ctx.register(
      WEATHER_NAMESPACES,
      weatherCapabilities({
        source,
        timeZone: () => Intl.DateTimeFormat().resolvedOptions().timeZone,
      }),
    )
  },
}
