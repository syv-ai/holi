import { readFile, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  CapabilityError,
  isBehindRefusedLink,
  paramsObject,
  runGit,
  stringParam,
  shippedStanding,
} from '../../../../main/plugin-api'
import type { AcceptsSettings } from './doctor'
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
  since: string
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

type Standing = ReturnType<typeof shippedStanding>

export type WiredHook =
  | { wired: true; standing: Standing }
  | { wired: false; why: Fault; file: string; setting?: string; standing?: Standing }

export function wiredHookParams(raw: unknown): HookQuery {
  const p = paramsObject(raw)
  const script = stringParam(p, 'script')
  if (!/^[a-z0-9-]+$/.test(script)) throw new CapabilityError('BAD_REQUEST', 'not a hook script')
  return {
    event: stringParam(p, 'event'),
    matcher: stringParam(p, 'matcher'),
    script,
    since: stringParam(p, 'since'),
    inHoliSession: p.inHoliSession === true,
    cwd: typeof p.cwd === 'string' ? p.cwd : null,
  }
}

async function checkoutOf(folder: string): Promise<{ top: string; shared: string }> {
  const out = await runGit(folder, ['rev-parse', '--show-toplevel', '--git-common-dir'])
  const [top, shared] = out.split(/\r?\n/)
  return { top: await realpath(top!), shared: await realpath(resolve(folder, shared!)) }
}

function isInside(folder: string, parent: string): boolean {
  const way = relative(parent, folder)
  return way !== '..' && !way.startsWith(`..${sep}`) && !isAbsolute(way)
}

async function runsWithVaultSettings(
  root: string,
  { inHoliSession, cwd }: HookQuery,
): Promise<boolean> {
  if (cwd === null) return false
  const [vault, folder] = await Promise.all([realpath(root), realpath(cwd).catch(() => null)])
  if (folder === vault) return true
  if (!inHoliSession || folder === null || !isInside(folder, vault)) return false
  const [own, here] = await Promise.all([checkoutOf(vault), checkoutOf(folder)])
  return here.shared !== own.shared || here.top === own.top
}

const isUtf16 = (bytes: Buffer): boolean => bytes[0] === 0xff && bytes[1] === 0xfe

async function readThroughLinks(path: string, kind: 'settings' | 'script'): Promise<string | null> {
  try {
    if (!(await stat(path)).isFile())
      throw Object.assign(new Error(`${path} is not a file`), { code: 'EISDIR' })
    const bytes = await readFile(path)
    if (kind === 'script') return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return new TextDecoder(isUtf16(bytes) ? 'utf-16le' : 'utf-8').decode(bytes)
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException
    if (code === 'ENOENT' || code === 'ENOTDIR') return null
    throw error
  }
}

const CLOSED_TO_THE_AGENT_TOO = ['EISDIR', 'EACCES', 'EPERM', 'ELOOP']

interface SettingsFile {
  file: string
  text: string
  settings: Json | null
  rejected: string | null
}

async function readSettingsFile(root: string, file: string): Promise<SettingsFile> {
  let text: string
  try {
    text = (await readThroughLinks(resolve(root, file), 'settings')) ?? ''
  } catch (error) {
    if (!CLOSED_TO_THE_AGENT_TOO.includes((error as NodeJS.ErrnoException).code ?? '')) throw error
    return { file, text: '', settings: null, rejected: null }
  }
  const settings = settingsIn(text)
  return { file, text, settings, rejected: settings === null ? null : rejectedSetting(settings) }
}

const isAccepted = (read: SettingsFile): read is SettingsFile & { settings: Json } =>
  read.settings !== null && read.rejected === null

const mayTurnHooksOff = ({ text, settings }: SettingsFile): boolean =>
  settings === null
    ? text.includes('disableAllHooks')
    : settings.disableAllHooks !== undefined && settings.disableAllHooks !== false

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
  accepts: AcceptsSettings,
): Promise<WiredHook> {
  const refuse = (
    why: Fault,
    file: string,
    more: { setting?: string; standing?: Standing } = {},
  ): WiredHook => ({ wired: false, why, file, ...more })
  const refuseFile = ({ file, rejected }: SettingsFile, standing?: Standing): WiredHook =>
    rejected === null
      ? refuse('unreadable', file, { standing })
      : refuse('rejected', file, { setting: rejected, standing })
  if (!(await runsWithVaultSettings(root, query))) return refuse('elsewhere', root)

  const ownFile = join(query.inHoliSession ? configDirs.holi : configDirs.person, 'settings.json')
  const own = await readSettingsFile(root, ownFile)

  const judge = async (inVault: readonly SettingsFile[]): Promise<WiredHook> => {
    const accepted = inVault.filter(isAccepted)
    const leftOut = inVault.filter((read) => !isAccepted(read))

    const unsure = leftOut.find(mayTurnHooksOff)
    if (unsure !== undefined)
      return unsure.settings === null ? refuseFile(unsure) : refuse('hooks-off', unsure.file)
    const switches = [...accepted, own].find(
      ({ settings }) => settings?.disableAllHooks !== undefined,
    )
    if (switches !== undefined && mayTurnHooksOff(switches))
      return refuse('hooks-off', switches.file)

    const rel = hookScript(query.script)
    let script: string | null
    try {
      script = await readThroughLinks(join(root, rel), 'script')
    } catch {
      return refuse('unreadable', rel)
    }
    if (script === null)
      return refuse((await isBehindRefusedLink(root, rel)) ? 'linked' : 'no-script', rel)

    const standing = shippedStanding(rel, script, query.since)
    const wiring = accepted.map(({ file, settings }) => ({ file, is: wiringIn(settings, query) }))
    if (wiring.some(({ is }) => is === 'wired')) return { wired: true, standing }
    const faulty = leftOut.find(({ rejected }) => rejected !== null) ?? leftOut[0]
    if (faulty !== undefined) return refuseFile(faulty, standing)
    const changed = wiring.find(({ is }) => is === 'changed')
    if (changed !== undefined) return refuse('changed', changed.file, { standing })
    const linked =
      (await isBehindRefusedLink(root, SETTINGS)) &&
      (await isBehindRefusedLink(root, LOCAL_SETTINGS))
    return refuse(linked ? 'linked' : 'not-wired', SETTINGS, { standing })
  }

  const inVault = await Promise.all(
    [LOCAL_SETTINGS, SETTINGS].map((file) => readSettingsFile(root, file)),
  )
  const answer = await judge(inVault)
  const refusedByTheList =
    !answer.wired && inVault.some(({ file, rejected }) => rejected !== null && file === answer.file)
  if (!refusedByTheList) return answer
  return judge(
    await Promise.all(
      inVault.map(async (read) =>
        read.rejected !== null && (await accepts(read.file, read.text).catch(() => false))
          ? { ...read, rejected: null }
          : read,
      ),
    ),
  )
}
