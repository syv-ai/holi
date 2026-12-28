import type { RendererPlugin } from '@/plugin-api'
import { AUTOMATIONS_INFO, AUTOMATIONS_READY } from '../info'
import { AutomationsSection, AutomationWaits } from './automations-section'
import { AutomationsView } from './automations-view'
import { automationMenuEntriesAtom, runAutomationMenuEntryAtom } from './command-menu'
import {
  automationEvents,
  automationSessionItemsAtom,
  automationsLoadedAtom,
  automationsVault,
  loadAutomationsAtom,
} from './state'

export const automationsRenderer: RendererPlugin = {
  info: AUTOMATIONS_INFO,
  events: automationEvents,
  sidebarSection: AutomationWaits,
  agentsSlot: {
    order: 10,
    ...(AUTOMATIONS_READY ? { nav: AutomationsSection } : {}),
    main: AutomationsView,
    sessions: {
      items: automationSessionItemsAtom,
      status: automationsLoadedAtom,
      reload: loadAutomationsAtom,
    },
  },
  vault: automationsVault,
  ...(AUTOMATIONS_READY
    ? { commandMenu: { entries: automationMenuEntriesAtom, run: runAutomationMenuEntryAtom } }
    : {}),
}
