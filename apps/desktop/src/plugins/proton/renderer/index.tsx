import { Cable } from 'lucide-react'
import type { RendererPlugin } from '@/plugin-api'
import { PROTON_INFO } from '../info'
import { ProtonSettings } from './proton-settings'

export const protonRenderer: RendererPlugin = {
  info: PROTON_INFO,
  settingsSections: [
    {
      id: 'profile',
      within: 'connections',
      label: 'Proton CLI',
      icon: Cable,
      description: 'Connect one locally managed Proton CLI profile.',
      headings: [],
      files: [],
      Component: ProtonSettings,
    },
  ],
}
