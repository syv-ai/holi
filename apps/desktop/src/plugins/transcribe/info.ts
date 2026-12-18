import type { PluginInfo } from '@holi/shared'

export const TRANSCRIBE_INFO: PluginInfo = {
  id: 'transcribe',
  label: 'Transcribe',
  default: false,
  requires: ['agent', 'tasks'],
  description:
    'A Meetings tab: records a meeting (your microphone and the meeting’s sound), captions it live with syv.ai, groups it into topics with minutes, and sends a topic to Claude or a Holi as a task.',
  whenOff:
    'The Meetings tab goes. Meetings already recorded stay on this machine, with their transcripts and minutes in the vault.',
}
