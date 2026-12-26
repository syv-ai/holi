import { constants, readlinkSync, unlinkSync } from 'node:fs'
import {
  access,
  mkdir,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  symlink,
} from 'node:fs/promises'
import { delimiter, join, normalize, relative, sep } from 'node:path'
import { vaultRelPath } from '@holi/shared'
import { isLinked, VAULT_PLUGIN_COMMANDS_DIR } from '../../../main/plugin-api'

export interface PluginCommands {
  id: string
  bin: Record<string, string>
  codeDir: string
}

interface RefusedCommand {
  id: string
  name: string
  reason: string
}

export interface LinkedCommands {
  linked: string[]
  refused: RefusedCommand[]
  error?: string
}

const inside = (root: string, path: string) => {
  const rel = relative(root, path)
  return rel !== '' && !rel.startsWith('..') && !rel.startsWith(sep) && rel !== path
}

async function onPath(name: string, searchPath: string, except: string): Promise<string | null> {
  for (const dir of searchPath.split(delimiter)) {
    if (dir === '' || dir === except) continue
    const candidate = join(dir, name)
    const ok = await access(candidate, constants.X_OK)
      .then(() => stat(candidate))
      .then((s) => s.isFile())
      .catch(() => false)
    if (ok) return candidate
  }
  return null
}

async function targetOf(
  codeDir: string,
  file: string,
): Promise<{ ok: true; path: string } | { ok: false; reason: string }> {
  const root = await realpath(codeDir).catch(() => null)
  if (root === null) return { ok: false, reason: `the plugin's folder ${codeDir} can't be read` }
  const path = await realpath(join(root, file)).catch(() => null)
  if (path === null) return { ok: false, reason: `${file} is not in the plugin` }
  if (!inside(root, path)) return { ok: false, reason: `${file} points outside the plugin` }
  const s = await stat(path).catch(() => null)
  if (s === null || !s.isFile() || (s.mode & 0o111) === 0)
    return { ok: false, reason: `${file} is not an executable file` }
  return { ok: true, path }
}

const rebuilding = new Map<string, Promise<unknown>>()

const lastLinked = new Map<string, LinkedCommands>()

export function linkedIn(root: string): LinkedCommands | null {
  return lastLinked.get(root) ?? null
}

export function linkCommands(
  root: string,
  dir: string,
  plugins: readonly PluginCommands[] | (() => Promise<readonly PluginCommands[]>),
  searchPath: string,
): Promise<LinkedCommands> {
  const run = (rebuilding.get(root) ?? Promise.resolve())
    .catch(() => {})
    .then(async () => {
      try {
        const result = await rebuild(
          dir,
          typeof plugins === 'function' ? await plugins() : plugins,
          searchPath,
        )
        lastLinked.set(root, result)
        return result
      } catch (err) {
        lastLinked.set(root, {
          linked: [],
          refused: [],
          error: err instanceof Error ? err.message : String(err),
        })
        throw err
      }
    })
  rebuilding.set(root, run)
  void run
    .catch(() => {})
    .finally(() => {
      if (rebuilding.get(root) === run) rebuilding.delete(root)
    })
  return run
}

async function rebuild(
  dir: string,
  plugins: readonly PluginCommands[],
  searchPath: string,
): Promise<LinkedCommands> {
  const staging = `${dir}.next`
  await rm(staging, { recursive: true, force: true })
  await mkdir(staging, { recursive: true })
  const owner = new Map<string, string>()
  const refused: RefusedCommand[] = []
  for (const plugin of [...plugins].sort((a, b) => a.id.localeCompare(b.id))) {
    for (const [name, file] of Object.entries(plugin.bin)) {
      const refuse = (reason: string) => refused.push({ id: plugin.id, name, reason })
      const taken = owner.get(name)
      if (taken !== undefined) {
        refuse(`${taken} already adds ${name}`)
        continue
      }
      const existing = await onPath(name, searchPath, dir)
      if (existing !== null) {
        refuse(`${existing} already answers to ${name}`)
        continue
      }
      const target = await targetOf(plugin.codeDir, file)
      if (!target.ok) {
        refuse(target.reason)
        continue
      }
      await symlink(target.path, join(staging, name))
      owner.set(name, plugin.id)
    }
  }
  await rm(dir, { recursive: true, force: true })
  await rename(staging, dir)
  return { linked: [...owner.keys()].sort(), refused }
}

export function unlinkCommands(root: string, dir: string): Promise<LinkedCommands> {
  return linkCommands(root, dir, [], '')
}

function linkTarget(path: string): string | null {
  try {
    return readlinkSync(path)
  } catch {
    return null
  }
}

async function removeIfEmpty(dir: string): Promise<void> {
  await rmdir(dir).catch((error: NodeJS.ErrnoException) => {
    if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code ?? '')) throw error
  })
}

export async function removeVaultCommands(
  root: string,
  storeDir: string,
  installed: () => Promise<readonly PluginCommands[]>,
): Promise<void> {
  const stores = [storeDir, await realpath(storeDir).catch(() => storeDir)]
  const linkedByHoli = async (name: string, target: string) => {
    if (normalize(target) !== target) return false
    if (stores.some((store) => inside(store, target))) return true
    for (const { bin, codeDir } of await installed()) {
      if (!Object.hasOwn(bin, name)) continue
      const own = await targetOf(codeDir, bin[name]!)
      if (own.ok && own.path === target) return true
    }
    return false
  }
  const failures: unknown[] = []
  const attempt = (work: () => Promise<void>) => work().catch((err) => void failures.push(err))
  for (const folder of [VAULT_PLUGIN_COMMANDS_DIR, `${VAULT_PLUGIN_COMMANDS_DIR}.next`]) {
    const linked = () => isLinked(root, vaultRelPath(folder))
    if (await linked()) continue
    const dir = join(root, folder)
    const names = await readdir(dir).catch(() => null)
    if (names === null) continue
    for (const name of names) {
      const path = join(dir, name)
      const target = await readlink(path).catch(() => null)
      if (target === null) continue
      await attempt(async () => {
        if (!(await linkedByHoli(name, target)) || (await linked())) return
        if (linkTarget(path) === target) unlinkSync(path)
      })
    }
    await attempt(async () => {
      if (!(await linked())) await removeIfEmpty(dir)
    })
  }
  if (failures.length > 0) throw new AggregateError(failures, 'some links were not removed')
}
