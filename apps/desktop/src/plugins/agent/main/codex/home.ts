import { randomBytes } from 'node:crypto'
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { parse, stringify } from 'smol-toml'
import { SCRATCHPAD_GUIDANCE } from '../../shared/scratchpad-guidance'

export const personCodexHome = (env: NodeJS.ProcessEnv = process.env): string =>
  env.CODEX_HOME !== undefined && env.CODEX_HOME !== '' ? env.CODEX_HOME : join(homedir(), '.codex')

const HOME = 'codex-home'
const AUTH_GIVEN = 'codex-auth.given.json'

const KEPT_KEYS = [
  'model',
  'model_provider',
  'model_providers',
  'model_reasoning_effort',
  'model_reasoning_summary',
  'model_verbosity',
  'model_context_window',
  'model_auto_compact_token_limit',
  'forced_login_method',
  'forced_chatgpt_workspace_id',
  'chatgpt_base_url',
] as const

const KEY_VARS = ['OPENAI_API_KEY', 'CODEX_API_KEY'] as const

function readOrNull(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

function spellings(path: string): string[] {
  let real = path
  try {
    real = realpathSync(path)
  } catch {}
  return real === path ? [path] : [path, real]
}

/** @public */
export function runConfig(personToml: string | null, untrusted: readonly string[] = []): string {
  let person: Record<string, unknown> = {}
  if (personToml !== null) {
    try {
      person = parse(personToml)
    } catch {
      throw new Error(
        "Codex's config.toml is not TOML Holi can read, so the run did not start. Fix it, then try again.",
      )
    }
  }
  const kept: Record<string, unknown> = {}
  for (const key of KEPT_KEYS) if (person[key] !== undefined) kept[key] = person[key]
  const projects: Record<string, { trust_level: 'untrusted' }> = {}
  for (const path of untrusted.flatMap(spellings)) projects[path] = { trust_level: 'untrusted' }
  return stringify({
    ...kept,
    cli_auth_credentials_store: 'file',
    ...(Object.keys(projects).length === 0 ? {} : { projects }),
  })
}

export function prepareCodexHome(
  state: string,
  untrusted: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): string {
  const person = personCodexHome(env)
  const home = join(state, HOME)
  mkdirSync(home, { recursive: true, mode: 0o700 })
  if (lstatSync(home).isSymbolicLink() || !lstatSync(home).isDirectory())
    throw new Error("Holi could not safely prepare Codex's run folder.")
  const guidance = join(home, 'AGENTS.override.md')
  try {
    if (lstatSync(guidance).isSymbolicLink() || !lstatSync(guidance).isFile())
      throw new Error("Holi could not safely prepare Codex's run guidance.")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  const temporary = join(home, `.scratchpad-${randomBytes(16).toString('hex')}.tmp`)
  writeFileSync(temporary, SCRATCHPAD_GUIDANCE + '\n', {
    flag: 'wx',
    mode: 0o600,
  })
  try {
    renameSync(temporary, guidance)
  } finally {
    rmSync(temporary, { force: true })
  }
  let config: string | null
  let auth: string | null
  try {
    config = readOrNull(join(person, 'config.toml'))
    auth = readOrNull(join(person, 'auth.json'))
  } catch {
    throw new Error(`Holi could not read Codex's folder (${person}), so the run did not start.`)
  }
  writeFileSync(join(home, 'config.toml'), runConfig(config, untrusted), { mode: 0o600 })
  if (auth === null) {
    rmSync(join(home, 'auth.json'), { force: true })
    rmSync(join(state, AUTH_GIVEN), { force: true })
    if (!KEY_VARS.some((name) => (env[name] ?? '') !== '')) {
      throw new Error(
        `Holi runs Codex here with a folder of its own and hands it the sign-in in ${join(person, 'auth.json')}, and there is none: Codex may keep it in the keychain. Set cli_auth_credentials_store = "file" in Codex's config.toml, sign in again (codex login), then try again.`,
      )
    }
    return home
  }
  writeFileSync(join(home, 'auth.json'), auth, { mode: 0o600 })
  writeFileSync(join(state, AUTH_GIVEN), auth, { mode: 0o600 })
  return home
}

const isObject = (text: string): boolean => {
  try {
    const value: unknown = JSON.parse(text)
    return value !== null && typeof value === 'object' && !Array.isArray(value)
  } catch {
    return false
  }
}

export async function releaseCodexHome(
  state: string,
  env: NodeJS.ProcessEnv = process.env,
  signal?: AbortSignal,
): Promise<void> {
  let next: string | undefined
  try {
    signal?.throwIfAborted()
    const given = await readFile(join(state, AUTH_GIVEN), 'utf8').catch(() => null)
    const after = await readFile(join(state, HOME, 'auth.json'), 'utf8').catch(() => null)
    if (given === null || after === null || after === given || !isObject(after)) return
    const auth = join(personCodexHome(env), 'auth.json')
    const target = realpathSync(auth)
    if ((await readFile(target, 'utf8')) !== given) return
    signal?.throwIfAborted()
    next = join(dirname(target), `.${basename(target)}.holi-${randomBytes(16).toString('hex')}`)
    await writeFile(next, after, { mode: 0o600, flag: 'wx' }).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException)?.code === 'EEXIST') next = undefined
      throw error
    })
    signal?.throwIfAborted()
    if (realpathSync(auth) !== target || readOrNull(target) !== given) return
    renameSync(next, target)
    next = undefined
    writeFileSync(join(state, AUTH_GIVEN), after, { mode: 0o600 })
  } catch {
  } finally {
    if (next !== undefined) await rm(next, { force: true }).catch(() => {})
    signal?.throwIfAborted()
  }
}
