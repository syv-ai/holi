/**
 * Codex's own folder for a run Holi starts unwatched or fenced
 * (`CODEX_HOME`, in the run's state folder; `index.ts` says which runs).
 *
 * **Why a folder of its own.** Codex reads its MCP servers, plugins, skills
 * and hooks out of `CODEX_HOME`, and a `-c mcp_servers={}` override does not
 * clear the servers its `config.toml` names (Codex 0.166.0 still lists them),
 * so the only way to run it without the person's tools is a home that has
 * none.
 *
 * **What it gets.** Only what signing in and choosing a model need:
 *
 * - `auth.json`, the person's, read through a symlink to what it names. Its
 *   text as handed over is kept beside the home (`AUTH_GIVEN`), so a token
 *   Codex refreshed in the run goes back afterwards (`releaseCodexHome`).
 * - a `config.toml` of the person's model and provider keys alone
 *   (`KEPT_KEYS`, `model_providers` among them), with the sign-in read from
 *   that file (`cli_auth_credentials_store = "file"`). Everything else is
 *   dropped: MCP servers, profiles, plugins, skills, hooks, `notify`, trusted
 *   projects, the sandbox and approval keys (Holi sets its own), and the
 *   global `AGENTS.md`.
 * - every folder the run could take for its project (`untrusted`: its
 *   working folder, the folder that holds it, the vault) marked untrusted.
 *   Codex trusts the folder it runs in by itself (it writes
 *   `trust_level = "trusted"` for it, keyed by the git root or else the
 *   folder) and then loads that project's `.codex/config.toml`, whose
 *   `[mcp_servers]` it would start outside the sandbox. An untrusted
 *   project's config is never read.
 *
 * With no `auth.json` and no API key in the environment there is no sign-in
 * to hand over (Codex may keep it in the keychain, whose entry is tied to
 * the home's path), and the run does not start: the message says how to sign
 * in so it can.
 *
 * No `electron` import: this loads under plain Node in the tests.
 */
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

/** The person's Codex folder: `CODEX_HOME`, else `~/.codex`. */
export const personCodexHome = (env: NodeJS.ProcessEnv = process.env): string =>
  env.CODEX_HOME !== undefined && env.CODEX_HOME !== '' ? env.CODEX_HOME : join(homedir(), '.codex')

/** The run's Codex folder, inside its state folder. */
const HOME = 'codex-home'
/** The `auth.json` as it was handed over, beside the home, never in it. */
const AUTH_GIVEN = 'codex-auth.given.json'

/** The keys of the person's `config.toml` a run keeps: which model, on which
 *  provider, how it reasons, and how it signs in. */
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

/** The environment variables that sign Codex in without an `auth.json`. */
const KEY_VARS = ['OPENAI_API_KEY', 'CODEX_API_KEY'] as const

/** A file's text, or null when it is not there. Anything else throws. */
function readOrNull(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

/** A folder as given, and as the disk names it when that differs (`/tmp` is
 *  `/private/tmp` on macOS): Codex keys a project by its absolute path. */
function spellings(path: string): string[] {
  let real = path
  try {
    real = realpathSync(path)
  } catch {
    // Not made yet: the path as given is the one Codex sees.
  }
  return real === path ? [path] : [path, real]
}

/**
 * The `config.toml` a run gets, out of the person's: `KEPT_KEYS` alone, the
 * sign-in read from `auth.json`, and each folder of `untrusted` (absolute)
 * an untrusted project.
 * @public exported for its test
 */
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

/**
 * Make (or refresh, for a follow-up turn) the run's Codex folder in `state`,
 * and return it: the person's sign-in and model settings, nothing else, and
 * the folders of `untrusted` untrusted projects. Each call hands over the
 * person's `auth.json` as it is now.
 */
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
  writeFileSync(temporary, SCRATCHPAD_GUIDANCE + String.fromCharCode(10), {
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

/**
 * After a run's process exited: the sign-in Codex refreshed in it goes back
 * into the person's `auth.json` (through a symlink to what it names), but
 * only while theirs is still the one handed over. One that changed meanwhile
 * (another Codex refreshed it, or they signed in again) is newer and stands.
 * Best effort unless the caller's deadline revokes permission to release.
 */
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
    // Its own name: jobs in this process may release at the same time.
    next = join(dirname(target), `.${basename(target)}.holi-${randomBytes(16).toString('hex')}`)
    await writeFile(next, after, { mode: 0o600, flag: 'wx' }).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException)?.code === 'EEXIST') next = undefined
      throw error
    })
    signal?.throwIfAborted()
    // Recheck after staging. Keep the check and both mutations in this turn
    // so a deadline or another release cannot intervene between them.
    if (realpathSync(auth) !== target || readOrNull(target) !== given) return
    renameSync(next, target)
    next = undefined
    // A follow-up turn compares against what the person's file now holds.
    writeFileSync(join(state, AUTH_GIVEN), after, { mode: 0o600 })
  } catch {
    // Best effort: Codex can refresh the sign-in again.
  } finally {
    if (next !== undefined) await rm(next, { force: true }).catch(() => {})
    signal?.throwIfAborted()
  }
}
