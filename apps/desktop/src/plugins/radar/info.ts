/** What Radar is, for both of its sides. */
import type { PluginInfo } from '@holi/shared'

/** Off by default: it reads a person's GitHub, mail, Discord and Dash, so a
 *  person turns it on. */
export const RADAR_INFO: PluginInfo = {
  id: 'radar',
  label: 'Radar',
  default: false,
  // The radar skill, and `holi radar` in the agent's allow list.
  addsTo: ['agent'],
  // Triage and the connected-tools sweep are agent runs; quick adds and the
  // tasks source are task files.
  requires: ['agent', 'tasks'],
  description:
    'One ranked list of your work, kept by itself: pull requests and reviews, Dash tasks, branches with no pull request, invites, tasks, open checkboxes, and what mail, Discord and meetings ask of you. Items go away when their source says they are done.',
  whenOff:
    'The Radar app and its status item go, and nothing is swept. What it kept on this machine stays in .holi/state/radar/, unused.',
  // Everything here is the person's own, so it is this machine's.
  settings: [
    {
      key: 'discordUserId',
      label: 'Your Discord user id',
      explanation:
        'Your own id in Discord (right-click your name with Developer Mode on, Copy User ID): messages that mention it are yours.',
      type: { kind: 'text' },
      default: '',
      target: 'local',
    },
    {
      key: 'discordChannels',
      label: 'Discord channels',
      explanation:
        'Channel ids the bot reads back through after Holi was closed. Mentions of you anywhere the bot can see are heard while Holi runs.',
      type: { kind: 'list' },
      default: [],
      target: 'local',
    },
    {
      key: 'mailQuery',
      label: 'Mail to read',
      explanation:
        "Gmail's search for the threads triage reads. Threads you answered last are never read.",
      type: { kind: 'text' },
      default: 'in:inbox newer_than:14d -category:promotions -category:social -category:forums',
      target: 'local',
    },
    {
      key: 'mcpConfig',
      label: 'Connected tools',
      explanation:
        'An MCP config file, by its full path, as Claude Code’s --mcp-config takes it (the one for your company’s work tracker, say). Read once an hour by a background Claude Code run.',
      type: { kind: 'text' },
      default: '',
      target: 'local',
    },
    {
      key: 'mcpAllow',
      label: 'Tools the run may use',
      explanation:
        'Claude Code permission rules for those servers’ tools, such as mcp__tracker. The run is told to read only, and is stopped when it reports.',
      type: { kind: 'list' },
      default: [],
      target: 'local',
    },
    {
      key: 'triageModel',
      label: 'Triage model',
      explanation: 'The Claude Code model that reads mail, messages and meetings.',
      type: { kind: 'text' },
      default: 'haiku',
      target: 'local',
    },
    {
      key: 'curateModel',
      label: 'Tidy-up and new-task model',
      explanation:
        'The Claude Code model that groups items into projects and suggests what to close and which cases to start, a few times a day, keeps each case’s turn and log current, and writes up the notes you add as tasks.',
      type: { kind: 'text' },
      default: 'sonnet',
      target: 'local',
    },
    {
      key: 'taskFolder',
      label: 'Folder for quick adds',
      explanation: 'Where Add to Radar puts the private task it makes. Empty is the vault root.',
      type: { kind: 'text' },
      default: '',
      target: 'local',
    },
    {
      key: 'projectLimit',
      label: 'Projects at once',
      explanation:
        'How many projects you mean to have going in a week. Radar shows how many you had, beside it, and never stops you. 0 for no limit.',
      type: { kind: 'number' },
      default: 0,
      target: 'local',
    },
    {
      key: 'projectItems',
      label: 'Open items per project',
      explanation:
        'How many open items one project may hold before the board marks it as too many. 0 for no mark.',
      type: { kind: 'number' },
      default: 8,
      target: 'local',
    },
    {
      key: 'morningHour',
      label: 'Morning notice',
      explanation:
        'The hour, 0 to 23, after which Radar tells you the day’s first three. -1 for never.',
      type: { kind: 'number' },
      default: 8,
      target: 'local',
    },
  ],
}
