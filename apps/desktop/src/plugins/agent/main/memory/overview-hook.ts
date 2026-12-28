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
import {
  leadsToFile,
  mergedFileInUse,
  SeedFileError,
  updateSeedFile,
} from '../../../../main/plugin-api'

const COMMAND = hookCommand('memory-overview')

const OUT_OF_REACH = 'the memory setting does not reach it'

const isOverview = (hook: unknown): boolean => isObject(hook) && hook.command === COMMAND

const sessionStart = (settings: Json, rel: string): unknown[] => {
  if (settings.hooks !== undefined && !isObject(settings.hooks)) {
    throw new SeedFileError(rel, `hooks must be an object, ${OUT_OF_REACH}`)
  }
  const groups = isObject(settings.hooks) ? settings.hooks.SessionStart : undefined
  if (groups !== undefined && !Array.isArray(groups)) {
    throw new SeedFileError(rel, `hooks.SessionStart must be an array, ${OUT_OF_REACH}`)
  }
  if (Array.isArray(groups)) {
    for (const [index, group] of groups.entries()) {
      if (!isObject(group) || !Array.isArray(group.hooks)) {
        throw new SeedFileError(
          rel,
          `hooks.SessionStart[${index}].hooks must be an array, ${OUT_OF_REACH}`,
        )
      }
    }
  }
  return Array.isArray(groups) ? groups : []
}

const runsOverview = (group: unknown): group is Json & { hooks: unknown[] } =>
  isObject(group) && Array.isArray(group.hooks) && group.hooks.some(isOverview)

function withSessionStart(settings: Json, groups: unknown[]): string {
  const hooks = isObject(settings.hooks) ? settings.hooks : {}
  return JSON.stringify({ ...settings, hooks: { ...hooks, SessionStart: groups } }, null, 2) + '\n'
}

const withOverview = (rel: string) => (text: string) => {
  const settings = readSettings(rel, text, OUT_OF_REACH)
  const groups = sessionStart(settings, rel)
  if (groups.some(runsOverview)) return null
  return withSessionStart(settings, [...groups, { hooks: [{ type: 'command', command: COMMAND }] }])
}

const withoutOverview = (rel: string) => (text: string) => {
  const settings = readSettings(rel, text, OUT_OF_REACH)
  const groups = sessionStart(settings, rel)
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
    const failures: unknown[] = []
    for (const rel of [SETTINGS, LOCAL_SETTINGS]) {
      await updateSeedFile(root, rel, withoutOverview(rel), active).catch((error: unknown) =>
        failures.push(error),
      )
    }
    if (failures.length > 0) throw new AggregateError(failures, failures.map(String).join('; '))
    return
  }
  if (!(await leadsToFile(root, hookScript('memory-overview')))) return
  const rel = await mergedFileInUse(root, [claudeSeed], SETTINGS)
  await updateSeedFile(root, rel, withOverview(rel), active)
}
