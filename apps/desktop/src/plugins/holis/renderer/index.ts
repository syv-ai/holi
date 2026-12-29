import { HOLIS_INFO } from '../info'
import type { RendererPlugin } from '@/plugin-api'
import { holiMenuEntriesAtom, runHoliMenuEntryAtom } from './command-menu'
import { DocumentHoliActions } from './document-holi-actions'
import { HoliDialogs } from './holi-dialogs'
import { HoliView } from './holi-view'
import { HolisInbox } from './holis-inbox'
import { HolisSection } from './holis-section'
import {
  holiEvents,
  holiSessionItemsAtom,
  holiSessionsStatusAtom,
  holisArcadeCastAtom,
  holisStatusAtom,
  holisVault,
  loadHolisAtom,
} from './state'

export const holisRenderer: RendererPlugin = {
  info: HOLIS_INFO,
  events: holiEvents,
  agentsSlot: {
    order: 20,
    sidebar: HolisSection,
    main: HoliView,
    inbox: HolisInbox,
    status: holisStatusAtom,
    sessions: {
      items: holiSessionItemsAtom,
      status: holiSessionsStatusAtom,
      reload: loadHolisAtom,
    },
  },
  drawers: [HoliDialogs],
  documentActions: DocumentHoliActions,
  vault: holisVault,
  arcadeCast: holisArcadeCastAtom,
  commandMenu: { entries: holiMenuEntriesAtom, run: runHoliMenuEntryAtom },
}
