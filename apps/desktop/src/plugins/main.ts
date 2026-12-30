import type { MainPlugin } from '../main/plugin-api'
import { agentMain } from './agent/main'
import { automationsMain } from './automations/main'
import { holisMain } from './holis/main'
import { appsMain } from './apps/main'
import { communityMain } from './community/main'
import { communicationsMain } from './communications/main'
import { googleMain } from './google/main'
import { browserMain } from './browser/main'
import { linksMain } from './links/main'
import { pdfMain } from './pdf/main'
import { readerMain } from './reader/main'
import { tasksMain } from './tasks/main'
import { transcribeMain } from './transcribe/main'
import { openStandardsMain } from './open-standards/main'
import { protonMain } from './proton/main'

export const MAIN_PLUGINS: readonly MainPlugin[] = [
  agentMain,
  automationsMain,
  holisMain,
  tasksMain,
  pdfMain,
  readerMain,
  linksMain,
  browserMain,
  googleMain,
  communicationsMain,
  appsMain,
  communityMain,
  transcribeMain,
  openStandardsMain,
  protonMain,
]
