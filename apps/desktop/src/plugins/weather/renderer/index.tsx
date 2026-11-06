/**
 * Weather mood's renderer side: the start page's backdrop, the landscape for
 * the weather where the person is, in place of the arcade.
 */
import type { RendererPlugin } from '@/plugin-api'
import { WEATHER_INFO } from '../info'
import { WeatherBackdrop } from './weather-backdrop'

export const weatherRenderer: RendererPlugin = {
  info: WEATHER_INFO,
  backdrop: WeatherBackdrop,
}
