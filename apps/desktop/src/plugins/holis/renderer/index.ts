import { HOLIS_INFO, HOLIS_READY } from '../info'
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
    ...(HOLIS_READY ? { sidebar: HolisSection } : {}),
    main: HoliView,
    ...(HOLIS_READY ? { inbox: HolisInbox } : {}),
    status: holisStatusAtom,
    sessions: {
      items: holiSessionItemsAtom,
      status: holiSessionsStatusAtom,
      reload: loadHolisAtom,
    },
  },
  drawers: [HoliDialogs],
  ...(HOLIS_READY ? { documentActions: DocumentHoliActions } : {}),
  vault: holisVault,
  arcadeCast: holisArcadeCastAtom,
  ...(HOLIS_READY
    ? { commandMenu: { entries: holiMenuEntriesAtom, run: runHoliMenuEntryAtom } }
    : {}),
}
