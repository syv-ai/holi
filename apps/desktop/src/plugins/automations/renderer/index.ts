/**
 * The automations plugin's renderer side (docs/features/scheduled-agents.md):
 * its row under the Agents Inbox and its view, the list beside the editor
 * (the agent's slot).
 */
import type { RendererPlugin } from '@/plugin-api'
import { AUTOMATIONS_INFO, AUTOMATIONS_READY } from '../info'
import { AutomationsSection } from './automations-section'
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
  agentsSlot: {
    order: 10,
    ...(AUTOMATIONS_READY ? { nav: AutomationsSection } : {}),
    main: AutomationsView,
    // Its runs, in the agent's one session list.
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
