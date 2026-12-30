import type { RendererPlugin } from '@/plugin-api'
import { agentRenderer } from './agent/renderer'
import { automationsRenderer } from './automations/renderer'
import { holisRenderer } from './holis/renderer'
import { appsRenderer } from './apps/renderer'
import { communityRenderer } from './community/renderer'
import { communicationsRenderer } from './communications/renderer'
import { googleRenderer } from './google/renderer'
import { browserRenderer } from './browser/renderer'
import { linksRenderer } from './links/renderer'
import { pdfRenderer } from './pdf/renderer'
import { readerRenderer } from './reader/renderer'
import { tasksRenderer } from './tasks/renderer'
import { transcribeRenderer } from './transcribe/renderer'
import { openStandardsRenderer } from './open-standards/renderer'
import { protonRenderer } from './proton/renderer'

const { sidebarApps, ...google } = googleRenderer
export const RENDERER_PLUGINS: readonly RendererPlugin[] = [
  agentRenderer,
  automationsRenderer,
  holisRenderer,
  tasksRenderer,
  pdfRenderer,
  readerRenderer,
  linksRenderer,
  browserRenderer,
  google,
  communicationsRenderer([
    {
      provider: google.info.id,
      apps: sidebarApps,
      account: google.serviceAccount,
      serviceAccounts: google.serviceAccounts,
      prepareService: google.prepareService,
      setContacts: google.setContacts,
      watchNavigation: google.watchNavigation,
      recovery: google.recovery,
      navigateSource: google.navigateSource,
    },
  ]),
  appsRenderer,
  communityRenderer,
  transcribeRenderer,
  openStandardsRenderer,
  protonRenderer,
]
