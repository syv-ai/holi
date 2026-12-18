import { GlobeIcon } from 'lucide-react'
import type { RendererPlugin } from '@/plugin-api'
import { BROWSER_INFO } from '../info'
import { BrowserSurface } from './browser-surface'
import {
  BROWSER_SURFACE,
  browserEvents,
  browserMenuEntriesAtom,
  browserVault,
  runBrowserMenuEntryAtom,
  tabLooksAtom,
} from './state'

export const browserRenderer: RendererPlugin = {
  info: BROWSER_INFO,
  events: browserEvents,
  surfaces: [
    {
      kind: BROWSER_SURFACE,
      label: 'Browser',
      icon: GlobeIcon,
      render: BrowserSurface,
      keepMounted: true,
      unlisted: true,
      tabs: tabLooksAtom,
    },
  ],
  commandMenu: { entries: browserMenuEntriesAtom, run: runBrowserMenuEntryAtom },
  vault: browserVault,
}
