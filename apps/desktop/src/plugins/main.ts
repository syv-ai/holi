/**
 * Every plugin's main side, in this build. Imported only by the composition
 * root (`src/main/index.ts`); `src/plugins/renderer.ts` must name the same ids.
 */
import type { MainPlugin } from '../main/plugin-api'
import { agentMain } from './agent/main'
import { automationsMain } from './automations/main'
import { holisMain } from './holis/main'
import { appsMain } from './apps/main'
import { bookingMain } from './booking/main'
import { communityMain } from './community/main'
import { googleMain } from './google/main'
import { browserMain } from './browser/main'
import { linksMain } from './links/main'
import { pdfMain } from './pdf/main'
import { tasksMain } from './tasks/main'
import { transcribeMain } from './transcribe/main'
import { weatherMain } from './weather/main'

export const MAIN_PLUGINS: readonly MainPlugin[] = [
  agentMain,
  automationsMain,
  holisMain,
  tasksMain,
  pdfMain,
  linksMain,
  browserMain,
  googleMain,
  appsMain,
  communityMain,
  transcribeMain,
  bookingMain,
  weatherMain,
]
