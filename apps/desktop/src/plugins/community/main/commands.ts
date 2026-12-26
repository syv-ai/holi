import { constants } from 'node:fs'
import { access, mkdir, realpath, rename, rm, stat, symlink } from 'node:fs/promises'
import { delimiter, dirname, join, relative, sep } from 'node:path'
import { PLUGIN_COMMANDS_DIR } from '@holi/shared'
import { changeStateFolder } from '../../../main/plugin-api'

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
  plugins: readonly PluginCommands[] | (() => Promise<readonly PluginCommands[]>),
  searchPath: string,
): Promise<LinkedCommands> {
  const run = (rebuilding.get(root) ?? Promise.resolve())
    .catch(() => {})
    .then(async () => {
      try {
        const result = await rebuild(
          root,
          typeof plugins === 'function' ? await plugins() : plugins,
          searchPath,
        )
        lastLinked.set(root, result)
        return result
      } catch (err) {
        await rm(join(root, PLUGIN_COMMANDS_DIR), { recursive: true, force: true }).catch(() => {})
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
  root: string,
  plugins: readonly PluginCommands[],
  searchPath: string,
): Promise<LinkedCommands> {
  const folder = dirname(PLUGIN_COMMANDS_DIR)
  let result: LinkedCommands = {
    linked: [],
    refused: [],
    error: `${folder} is a link, or is in a linked folder`,
  }
  await changeStateFolder(root, folder, async (refuseLinks) => {
    result = await fill(root, plugins, searchPath, refuseLinks)
  })
  return result
}

async function fill(
  root: string,
  plugins: readonly PluginCommands[],
  searchPath: string,
  refuseLinks: () => Promise<void>,
): Promise<LinkedCommands> {
  const dir = join(root, PLUGIN_COMMANDS_DIR)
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
  await refuseLinks()
  await rm(dir, { recursive: true, force: true })
  await rename(staging, dir)
  return { linked: [...owner.keys()].sort(), refused }
}

export function unlinkCommands(root: string): Promise<LinkedCommands> {
  return linkCommands(root, [], '')
}
