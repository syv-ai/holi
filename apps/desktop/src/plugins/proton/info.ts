import type { PluginInfo } from '@holi/shared'

export const PROTON_INFO: PluginInfo = {
  id: 'proton',
  label: 'Proton CLI',
  default: false,
  description: 'Use an explicitly selected proton-cli profile from this machine.',
  whenOff: 'The selected Proton profile is unused; its session remains managed by proton-cli.',
}
