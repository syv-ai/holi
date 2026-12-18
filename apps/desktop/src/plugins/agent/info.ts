import type { PluginInfo } from '@holi/shared'

export const AGENT_INFO: PluginInfo = {
  id: 'agent',
  label: 'Agent',
  default: true,
  builtIn: true,
  description:
    'Claude Code in this vault, in tabs beside your notes, with the skills and hooks it was given.',
}
