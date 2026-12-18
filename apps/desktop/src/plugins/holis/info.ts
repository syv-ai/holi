import type { PluginInfo } from '@holi/shared'

export { HOLIS_READY } from '@holi/shared'

export const HOLIS_INFO: PluginInfo = {
  id: 'holis',
  label: 'Holis',
  default: true,
  requires: ['agent'],
  addsTo: ['agent'],
  description:
    'Agents of this vault with a soul and a memory: send one a document, or give one an automation to carry out.',
  whenOff:
    'Holis leave the Agents view and the Agent menu. Their folders stay in .holi/holis/, and come back when this is on again.',
}
