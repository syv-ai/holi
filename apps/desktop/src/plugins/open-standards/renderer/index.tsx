import { Cable } from 'lucide-react'
import type { RendererPlugin } from '@/plugin-api'
import { OPEN_STANDARDS_INFO } from '../info'
import { StandardsSettings } from './standards-settings'

export const openStandardsRenderer: RendererPlugin = {
  info: OPEN_STANDARDS_INFO,
  settingsSections: [
    {
      id: 'services',
      within: 'connections',
      label: 'Services',
      icon: Cable,
      description: 'Connect independently hosted mail and directory services.',
      headings: [],
      files: [],
      Component: StandardsSettings,
    },
  ],
}
