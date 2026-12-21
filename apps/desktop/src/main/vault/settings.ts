import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  isPluginsFileKey,
  parsePluginSettingsPatch,
  isTransformName,
  parseSettingsText,
  resolveVaultSettings,
  writePluginSettingsText,
  writeSettingsText,
  PLUGINS_FILE,
  PLUGINS_LOCAL_FILE,
  type SettingTarget,
  type ResolvedVaultSettings,
  SETTINGS_FILE,
  SETTINGS_LOCAL_FILE,
} from '@holi/shared'
import { installedInfos } from '../plugin-host/installed'

async function readOrNull(abs: string): Promise<string | null> {
  try {
    return await readFile(abs, 'utf8')
  } catch {
    return null
  }
}

export async function readVaultSettings(root: string): Promise<ResolvedVaultSettings> {
  let localUnreadable = false
  const [app, appLocal, plugins, pluginsLocal] = await Promise.all([
    readOrNull(join(root, SETTINGS_FILE)),
    readFile(join(root, SETTINGS_LOCAL_FILE), 'utf8').catch((error: NodeJS.ErrnoException) => {
      localUnreadable = error.code !== 'ENOENT'
      return null
    }),
    readOrNull(join(root, PLUGINS_FILE)),
    readOrNull(join(root, PLUGINS_LOCAL_FILE)),
  ])
  const resolved = resolveVaultSettings({ app, appLocal, plugins, pluginsLocal }, installedInfos())
  return localUnreadable ? { ...resolved, localFault: 'unreadable' } : resolved
}

export interface VaultSettingsWrite {
  committed?: Record<string, unknown>
  local?: Record<string, unknown>
}

const settingsWriteQueues = new Map<string, Promise<void>>()

async function mergeInto(
  abs: string,
  patch: Record<string, unknown>,
  target: SettingTarget,
  file: 'app' | 'plugins',
  beforeWrite?: () => void | Promise<void>,
): Promise<void> {
  const previous = settingsWriteQueues.get(abs) ?? Promise.resolve()
  const write = previous
    .catch(() => undefined)
    .then(async () => {
      await beforeWrite?.()
      await mergeIntoNow(abs, patch, target, file, beforeWrite)
    })
  settingsWriteQueues.set(abs, write)
  try {
    await write
  } finally {
    if (settingsWriteQueues.get(abs) === write) settingsWriteQueues.delete(abs)
  }
}

async function mergeIntoNow(
  abs: string,
  patch: Record<string, unknown>,
  target: SettingTarget,
  file: 'app' | 'plugins',
  beforeWrite?: () => void | Promise<void>,
): Promise<void> {
  const text = await readFile(abs, 'utf8').catch(() => null)
  const existing = parseSettingsText(text)
  const next: Record<string, unknown> = { ...existing, ...patch }
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete next[key]
  }

  if (patch.hooks !== undefined && patch.hooks !== null) {
    const before = existing.hooks
    const merged: Record<string, boolean> = {}
    for (const source of [before, patch.hooks]) {
      if (typeof source !== 'object' || source === null || Array.isArray(source)) continue
      for (const [name, value] of Object.entries(source as Record<string, unknown>)) {
        if (!isTransformName(name)) continue
        if (typeof value === 'boolean') merged[name] = value
        else if (value === null) delete merged[name]
      }
    }
    next.hooks = merged
  }
  if (file === 'plugins') {
    for (const key of Object.keys(patch)) {
      const before = existing[key]
      next[key] = {
        ...(typeof before === 'object' && before !== null && !Array.isArray(before) ? before : {}),
        ...(patch[key] as Record<string, unknown>),
      }
    }
  }

  await mkdir(dirname(abs), { recursive: true })
  const tmp = `${abs}.tmp`
  const written =
    file === 'app'
      ? writeSettingsText(next, target, installedInfos())
      : writePluginSettingsText(next, target, installedInfos())
  try {
    await writeFile(tmp, written, 'utf8')
    await beforeWrite?.()
    await rename(tmp, abs)
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => {})
    throw error
  }
}

export async function writeVaultSettings(
  root: string,
  write: VaultSettingsWrite,
  options: { beforeWrite?: () => void | Promise<void> } = {},
): Promise<void> {
  const known = installedInfos()
  const files = {
    committed: { app: SETTINGS_FILE, plugins: PLUGINS_FILE },
    local: { app: SETTINGS_LOCAL_FILE, plugins: PLUGINS_LOCAL_FILE },
  } as const
  const jobs: Promise<void>[] = []
  for (const target of ['committed', 'local'] as const) {
    const patch = write[target]
    if (patch === undefined) continue
    const split = { app: {} as Record<string, unknown>, plugins: {} as Record<string, unknown> }
    for (const [key, value] of Object.entries(patch)) {
      split[isPluginsFileKey(key, known) ? 'plugins' : 'app'][key] = value
    }
    for (const file of ['app', 'plugins'] as const) {
      if (Object.keys(split[file]).length === 0) continue
      jobs.push(
        mergeInto(join(root, files[target][file]), split[file], target, file, options.beforeWrite),
      )
    }
  }
  await Promise.all(jobs)
}

export async function writePluginSettings(
  root: string,
  pluginId: string,
  values: Record<string, unknown>,
): Promise<string[]> {
  const known = installedInfos()
  const info = known.find((p) => p.id === pluginId)
  if (info === undefined) return [`no plugin ${pluginId}`]
  const write: VaultSettingsWrite = {}
  const warnings: string[] = []
  for (const [key, value] of Object.entries(values)) {
    const setting = (info.settings ?? []).find((s) => s.key === key)
    if (setting === undefined) {
      warnings.push(`refused "${pluginId}.${key}": ${info.label} has no such setting`)
      continue
    }
    const { patch, warnings: refused } = parsePluginSettingsPatch(
      JSON.stringify({ [pluginId]: { [key]: value } }),
      known,
    )
    warnings.push(...refused)
    const block = (patch[pluginId] ?? {}) as Record<string, unknown>
    if (!(key in block)) continue
    const target = (write[setting.target] ??= {})
    target[pluginId] = {
      ...((target[pluginId] as Record<string, unknown>) ?? {}),
      [key]: block[key],
    }
  }
  await writeVaultSettings(root, write)
  return warnings
}
