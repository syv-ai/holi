import type { PluginInfo } from '@holi/shared'

export const OPEN_STANDARDS_INFO: PluginInfo = {
  id: 'open-standards',
  label: 'Open Standards',
  default: false,
  addsTo: ['agent'],
  description: 'Connect independently hosted JMAP Mail, CalDAV and CardDAV services.',
  whenOff: 'Connected services stay on this machine and are unused.',
}
