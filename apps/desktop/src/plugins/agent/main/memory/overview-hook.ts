import { claudeSeed } from '../claude/seed'
import {
  hookCommand,
  hookScript,
  isObject,
  LOCAL_SETTINGS,
  readSettings,
  SETTINGS,
  type Json,
} from '../claude/settings'
import { leadsToFile, mergedFileInUse, updateSeedFile } from '../../../../main/plugin-api'

const COMMAND = hookCommand('memory-overview')

const isOverview = (hook: unknown): boolean => isObject(hook) && hook.command === COMMAND

const sessionStart = (settings: Json): unknown[] =>
  isObject(settings.hooks) && Array.isArray(settings.hooks.SessionStart)
    ? settings.hooks.SessionStart
    : []

const runsOverview = (group: unknown): group is Json & { hooks: unknown[] } =>
  isObject(group) && Array.isArray(group.hooks) && group.hooks.some(isOverview)

function withSessionStart(settings: Json, groups: unknown[]): string {
  const hooks = isObject(settings.hooks) ? settings.hooks : {}
  return JSON.stringify({ ...settings, hooks: { ...hooks, SessionStart: groups } }, null, 2) + '\n'
}

const withOverview = (rel: string) => (text: string) => {
  const settings = readSettings(rel, text)
  const groups = sessionStart(settings)
  if (groups.some(runsOverview)) return null
  return withSessionStart(settings, [...groups, { hooks: [{ type: 'command', command: COMMAND }] }])
}

const withoutOverview = (rel: string) => (text: string) => {
  const settings = readSettings(rel, text)
  const groups = sessionStart(settings)
  if (!groups.some(runsOverview)) return null
  return withSessionStart(
    settings,
    groups.flatMap((group) => {
      if (!runsOverview(group)) return [group]
      const hooks = group.hooks.filter((hook) => !isOverview(hook))
      return hooks.length === 0 ? [] : [{ ...group, hooks }]
    }),
  )
}

export async function reconcileMemoryOverviewHook(
  root: string,
  enabled: boolean,
  active: () => boolean = () => true,
): Promise<void> {
  if (!active()) return
  if (!enabled) {
    await Promise.all(
      [SETTINGS, LOCAL_SETTINGS].map((rel) =>
        updateSeedFile(root, rel, withoutOverview(rel), active),
      ),
    )
    return
  }
  if (!(await leadsToFile(root, hookScript('memory-overview')))) return
  const rel = await mergedFileInUse(root, [claudeSeed], SETTINGS)
  await updateSeedFile(root, rel, withOverview(rel), active)
}
