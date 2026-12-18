import type { PluginInfo } from '@holi/shared'

export const APPS_INFO: PluginInfo = {
  id: 'apps',
  label: 'Vault apps',
  default: true,
  addsTo: ['agent'],
  description:
    'A folder ending in .app is a small web app the agent writes, opened in its own tab, with records that sync.',
  whenOff: 'An .app folder is an ordinary folder and nothing in it runs. Its records stay.',
}
