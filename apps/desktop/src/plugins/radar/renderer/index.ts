/**
 * Radar's renderer side (docs/features/radar.md): its app in the dock, the
 * next thing in the status tray, Radar and Add to Radar in the command menu,
 * the Discord bot's token and the conversations hook in Settings, and main's view kept in step while the
 * vault is open.
 */
import { MessageSquareText, MessagesSquare, Radar } from 'lucide-react'
import type { RendererPlugin } from '@/plugin-api'
import { RADAR_INFO } from '../info'
import { ConversationsSection } from './conversations-section'
import { DiscordSection } from './discord-section'
import { RadarStatusItem } from './radar-status-item'
import { RadarView } from './radar-view'
import {
  RADAR_APP,
  radarEvents,
  radarMenuEntriesAtom,
  radarVault,
  runRadarMenuEntryAtom,
} from './state'

export const radarRenderer: RendererPlugin = {
  info: RADAR_INFO,
  events: radarEvents,
  // First in the dock's apps: it is where a day starts.
  sidebarApps: [{ id: RADAR_APP, label: 'Radar', icon: Radar, order: 5, render: RadarView }],
  statusItems: [{ id: 'radar', side: 'right', order: 10, Component: RadarStatusItem }],
  commandMenu: { entries: radarMenuEntriesAtom, run: runRadarMenuEntryAtom },
  settingsSections: [
    {
      id: 'radar-discord',
      label: 'Discord',
      icon: MessagesSquare,
      description: 'The bot Radar reads Discord through.',
      headings: [],
      // The token is the machine's, kept encrypted by main.
      files: [],
      Component: DiscordSection,
    },
    {
      id: 'radar-conversations',
      label: 'Conversations',
      icon: MessageSquareText,
      description: 'The hook that tells Radar when a Claude Code conversation moved.',
      headings: [],
      // The hook is in the person's own Claude Code settings, which main edits.
      files: [],
      Component: ConversationsSection,
    },
  ],
  vault: radarVault,
}
