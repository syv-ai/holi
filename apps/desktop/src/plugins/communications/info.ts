import type { PluginInfo } from '@holi/shared'

export const COMMUNICATIONS_INFO: PluginInfo = {
  id: 'communications',
  label: 'Communications',
  default: true,
  builtIn: true,
  addsTo: ['agent'],
  description: 'Mail and Calendar views for connected provider accounts.',
  whenOff: 'Mail and Calendar views are unavailable.',
}
