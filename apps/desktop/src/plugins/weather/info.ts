/** What Weather mood is, for both of its sides. */
import type { PluginInfo } from '@holi/shared'

/** Off by default: it reads the weather from a service on the internet, so a
 *  person turns it on. */
export const WEATHER_INFO: PluginInfo = {
  id: 'weather',
  label: 'Weather mood',
  default: false,
  description:
    'Draws a painted landscape for the weather where you are behind the start page, in place of the arcade: terraces in sun, a cold coast under cloud, the Himalaya in snow, a rainforest in rain, and dunes under the moon from sunset to sunrise. Asks open-meteo.com for the weather, with the place name and nothing else.',
  whenOff:
    'The start page shows the arcade again. The last pictures and weather it kept on this machine stay there, unused.',
  // Where you are is your own, so these are this machine's.
  settings: [
    {
      key: 'place',
      label: 'Place',
      explanation:
        'Where the weather is read, as a town or city. Empty, it is the city of this machine’s time zone.',
      type: { kind: 'text' },
      default: '',
      target: 'local',
    },
    {
      key: 'show',
      label: 'Landscape',
      explanation:
        'Which landscape the start page shows. Follow the weather turns to the night at sunset.',
      type: {
        kind: 'enum',
        options: [
          { value: 'weather', label: 'Follow the weather' },
          { value: 'sunny', label: 'Sunny' },
          { value: 'cloudy', label: 'Cloudy' },
          { value: 'snowing', label: 'Snowing' },
          { value: 'rainy', label: 'Rainy' },
          { value: 'night', label: 'Night' },
        ],
      },
      default: 'weather',
      target: 'local',
    },
  ],
}
