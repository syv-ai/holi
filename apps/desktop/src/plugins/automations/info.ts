import type { PluginInfo } from '@holi/shared'

export const AUTOMATIONS_INFO: PluginInfo = {
  id: 'automations',
  label: 'Automations',
  default: true,
  requires: ['agent'],
  addsTo: ['agent'],
  description:
    'Prompts this machine runs as agent sessions on a schedule, while the vault is open, each one carried out by Claude Code or a Holi.',
  whenOff:
    'Nothing runs on a schedule, and automations leave the Agents view. Their files stay in .holi/schedules/, and what each was approved for here stays too.',
}

export const AUTOMATIONS_READY: boolean = false
