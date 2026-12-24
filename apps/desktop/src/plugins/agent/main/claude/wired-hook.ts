import { readFile, realpath, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import {
  CapabilityError,
  isBehindRefusedLink,
  paramsObject,
  runGit,
  stringParam,
} from '../../../../main/plugin-api'
import { rejectedSetting } from './rejected-settings'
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
  inHoliSession: boolean
  cwd: string | null
}

type Fault =
  | 'elsewhere'
  | 'unreadable'
  | 'rejected'
  | 'hooks-off'
  | 'no-script'
  | 'changed'
  | 'linked'
  | 'not-wired'

export type WiredHook =
  | { wired: true; script: string }
  | { wired: false; why: Fault; file: string; setting?: string; script?: string }

export function wiredHookParams(raw: unknown): HookQuery {
  const p = paramsObject(raw)
  const script = stringParam(p, 'script')
  if (!/^[a-z0-9-]+$/.test(script)) throw new CapabilityError('BAD_REQUEST', 'not a hook script')
  return {
    event: stringParam(p, 'event'),
    matcher: stringParam(p, 'matcher'),
    script,
    inHoliSession: p.inHoliSession === true,
    cwd: typeof p.cwd === 'string' ? p.cwd : null,
  }
}

const checkoutOf = (cwd: string): Promise<{ top: string; shared: string } | null> =>
  runGit(cwd, ['rev-parse', '--show-toplevel', '--git-common-dir']).then(
    async (out) => {
      const [top, shared] = out.split(/\r?\n/)
      return { top: await realpath(top!), shared: await realpath(resolve(cwd, shared!)) }
    },
    () => null,
  )

async function runsWithVaultSettings(
  root: string,
  { inHoliSession, cwd }: HookQuery,
): Promise<boolean> {
  if (cwd === null) return false
  if (!inHoliSession) {
    const [vault, folder] = await Promise.all([realpath(root), realpath(cwd).catch(() => null)])
    return folder === vault
  }
  const [vault, here] = await Promise.all([checkoutOf(root), checkoutOf(cwd)])
  return here === null || here.shared !== vault?.shared || here.top === vault.top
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
  configDirs: { holi: string; person: string },
  query: HookQuery,
): Promise<WiredHook> {
  const refuse = (
    why: Fault,
    file: string,
    more: { setting?: string; script?: string } = {},
  ): WiredHook => ({ wired: false, why, file, ...more })
  if (!(await runsWithVaultSettings(root, query))) return refuse('elsewhere', root)

  const inVault: { file: string; settings: Json }[] = []
  for (const file of [LOCAL_SETTINGS, SETTINGS]) {
    const settings = await readSettingsFile(join(root, file))
    if (settings === null) return refuse('unreadable', file)
    const setting = rejectedSetting(settings)
    if (setting !== null) return refuse('rejected', file, { setting })
    inVault.push({ file, settings })
  }
  const ownFile = join(query.inHoliSession ? configDirs.holi : configDirs.person, 'settings.json')
  const own = await readSettingsFile(ownFile)
  const switches = [...inVault, { file: ownFile, settings: own ?? {} }].find(
    ({ settings }) => settings.disableAllHooks !== undefined,
  )
  if (switches !== undefined && switches.settings.disableAllHooks !== false)
    return refuse('hooks-off', switches.file)

  const rel = hookScript(query.script)
  let script: string | null
  try {
    script = await readThroughLinks(join(root, rel))
  } catch {
    return refuse('unreadable', rel)
  }
  if (script === null)
    return refuse((await isBehindRefusedLink(root, rel)) ? 'linked' : 'no-script', rel)

  const wiring = inVault.map(({ file, settings }) => ({ file, is: wiringIn(settings, query) }))
  if (wiring.some(({ is }) => is === 'wired')) return { wired: true, script }
  const changed = wiring.find(({ is }) => is === 'changed')
  if (changed !== undefined) return refuse('changed', changed.file, { script })
  const linked =
    (await isBehindRefusedLink(root, SETTINGS)) && (await isBehindRefusedLink(root, LOCAL_SETTINGS))
  return refuse(linked ? 'linked' : 'not-wired', SETTINGS, { script })
}
