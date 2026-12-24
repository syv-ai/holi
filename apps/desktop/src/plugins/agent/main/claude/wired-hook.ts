import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  CapabilityError,
  isBehindRefusedLink,
  paramsObject,
  stringParam,
} from '../../../../main/plugin-api'
import {
  hookCommand,
  hookScript,
  isObject,
  LOCAL_SETTINGS,
  settingsIn,
  SETTINGS,
  type Json,
} from './settings'

interface HookQuery {
  event: string
  matcher: string
  script: string
}

type Fault = 'unreadable' | 'hooks-off' | 'no-script' | 'changed' | 'linked' | 'not-wired'

export type WiredHook = { wired: true; script: string } | { wired: false; why: Fault; file: string }

const CONFIG_SETTINGS = "the agent's own settings.json"

export function wiredHookParams(raw: unknown): HookQuery {
  const p = paramsObject(raw)
  const script = stringParam(p, 'script')
  if (!/^[a-z0-9-]+$/.test(script)) throw new CapabilityError('BAD_REQUEST', 'not a hook script')
  return { event: stringParam(p, 'event'), matcher: stringParam(p, 'matcher'), script }
}

async function readThroughLinks(path: string): Promise<string | null> {
  try {
    if (!(await stat(path)).isFile()) throw new Error(`${path} is not a file`)
    return new TextDecoder('utf-8', { fatal: true }).decode(await readFile(path))
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException
    if (code === 'ENOENT' || code === 'ENOTDIR') return null
    throw error
  }
}

const readSettingsFile = (path: string): Promise<Json | null> =>
  readThroughLinks(path).then(settingsIn, () => null)

const isOff = (settings: Json): boolean =>
  settings.disableAllHooks !== undefined && settings.disableAllHooks !== false

function wiringIn(
  settings: Json,
  { event, matcher, script }: HookQuery,
): 'wired' | 'changed' | null {
  const groups = isObject(settings.hooks) ? settings.hooks[event] : undefined
  if (!Array.isArray(groups)) return null
  const hooks = groups.flatMap((group: unknown) =>
    isObject(group) && group.matcher === matcher && Array.isArray(group.hooks) ? group.hooks : [],
  )
  const command = hookCommand(script)
  const asWritten = (hook: unknown): boolean =>
    isObject(hook) &&
    hook.type === 'command' &&
    hook.command === command &&
    Object.keys(hook).length === 2
  if (hooks.some(asWritten)) return 'wired'
  return JSON.stringify(hooks).includes(hookScript(script)) ? 'changed' : null
}

export async function wiredHook(
  root: string,
  configDir: string,
  query: HookQuery,
): Promise<WiredHook> {
  const refuse = (why: Fault, file: string): WiredHook => ({ wired: false, why, file })
  const inVault: [string, Json][] = []
  for (const [file, path] of [
    [SETTINGS, join(root, SETTINGS)],
    [LOCAL_SETTINGS, join(root, LOCAL_SETTINGS)],
    [CONFIG_SETTINGS, join(configDir, 'settings.json')],
  ] as const) {
    const settings = await readSettingsFile(path)
    if (settings === null) return refuse('unreadable', file)
    if (isOff(settings)) return refuse('hooks-off', file)
    if (file !== CONFIG_SETTINGS) inVault.push([file, settings])
  }

  const rel = hookScript(query.script)
  let script: string | null
  try {
    script = await readThroughLinks(join(root, rel))
  } catch {
    return refuse('unreadable', rel)
  }
  if (script === null)
    return refuse((await isBehindRefusedLink(root, rel)) ? 'linked' : 'no-script', rel)

  const wiring = inVault.map(([file, settings]) => ({ file, is: wiringIn(settings, query) }))
  if (wiring.some(({ is }) => is === 'wired')) return { wired: true, script }
  const changed = wiring.find(({ is }) => is === 'changed')
  if (changed !== undefined) return refuse('changed', changed.file)
  const linked =
    (await isBehindRefusedLink(root, SETTINGS)) && (await isBehindRefusedLink(root, LOCAL_SETTINGS))
  return refuse(linked ? 'linked' : 'not-wired', SETTINGS)
}
