import type { PluginInfo } from '@holi/shared'

export const GOOGLE_INFO: PluginInfo = {
  id: 'google',
  label: 'Google',
  default: true,
  addsTo: ['agent'],
  description:
    'Mail and Calendar, for you and for the agent, once you connect a Google account on this machine.',
  whenOff:
    'Mail and Calendar stop, including Calendar reminders. A connected account stays connected on this machine, unused.',
  settings: [
    {
      key: 'calendars',
      label: 'Calendars',
      explanation:
        'Which of your calendars Calendar, apps and the agent read in this vault, by calendar id. One left out follows the default: your own calendars on, others off.',
      type: { kind: 'switches' },
      default: {},
      target: 'local',
    },
    {
      key: 'mailNotifications',
      label: 'New mail notifications',
      explanation: 'Show a desktop notification when new mail arrives in this vault.',
      type: { kind: 'boolean' },
      default: false,
      target: 'local',
      localOnly: true,
    },
    {
      key: 'anonymizeMailNotifications',
      label: 'Hide email details in notifications',
      explanation: 'Show only an arrival count, without sender or subject.',
      type: { kind: 'boolean' },
      default: false,
      target: 'local',
      localOnly: true,
    },
    {
      key: 'imagesFromAllSenders',
      label: 'Images from all senders',
      explanation:
        'Load remote images automatically from every sender in this vault on this machine. This can tell senders when you open mail. Turn off to block images again, except for trusted senders.',
      type: { kind: 'boolean' },
      default: false,
      target: 'local',
      localOnly: true,
    },
    {
      key: 'imageSenders',
      label: 'Images from',
      explanation:
        'Senders whose remote images always load in this vault, by address. Images are blocked otherwise, since loading one tells the sender you opened it.',
      type: { kind: 'list' },
      default: [],
      target: 'local',
      localOnly: true,
    },
    {
      key: 'timeFormat',
      label: 'Clock',
      explanation: 'How the Calendar writes times: 14:30, or 2:30 PM.',
      type: {
        kind: 'enum',
        options: [
          { value: '24h', label: '24-hour' },
          { value: '12h', label: '12-hour' },
        ],
      },
      default: '24h',
      target: 'committed',
    },
    {
      key: 'weekNumbers',
      label: 'Week numbers',
      explanation: 'ISO week numbers, Monday first, down the side of the Calendar’s month.',
      type: { kind: 'boolean' },
      default: true,
      target: 'committed',
    },
  ],
}
