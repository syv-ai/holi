import { basename } from 'node:path'
import { isAppBundlePath, type PluginManifest } from '@holi/shared'
import { CapabilityError } from '../../../main/plugin-api'
import { transactSkillRefresh, type SkillSnapshot } from './skill-transaction'
import { publishApps } from './app-publication'

export async function refreshSkills(
  manifest: Pick<PluginManifest, 'skills'>,
  codeDir: string,
  vaultRoot: string,
  options: {
    force: boolean
    guard: () => void | Promise<void>
    expectedSnapshots?: readonly SkillSnapshot[]
    validateSnapshot?: (snapshots: readonly SkillSnapshot[]) => Promise<void> | void
    retainOriginals?: boolean
  },
): Promise<string[]> {
  const names = (manifest.skills ?? []).map((path) => basename(path))
  if (new Set(names.map((name) => name.toLocaleLowerCase('en-US'))).size !== names.length)
    throw new CapabilityError('BAD_REQUEST', 'skill paths have colliding destination names')
  return transactSkillRefresh(
    (manifest.skills ?? []).map((path) => ({ path, name: basename(path) })),
    codeDir,
    vaultRoot,
    options,
  )
}

export async function writeSkills(
  manifest: Pick<PluginManifest, 'skills'>,
  codeDir: string,
  vaultRoot: string,
  options: {
    guard?: () => void | Promise<void>
    expectedSnapshots?: readonly SkillSnapshot[]
    validateSnapshot?: (snapshots: readonly SkillSnapshot[]) => Promise<void> | void
  } = {},
): Promise<string[]> {
  if ((manifest.skills ?? []).length === 0) return []
  return refreshSkills(manifest, codeDir, vaultRoot, {
    force: true,
    guard: options.guard ?? (() => {}),
    retainOriginals: true,
    ...(options.expectedSnapshots === undefined
      ? {}
      : { expectedSnapshots: options.expectedSnapshots }),
    ...(options.validateSnapshot === undefined
      ? {}
      : { validateSnapshot: options.validateSnapshot }),
  })
}

export async function seedApps(
  manifest: Pick<PluginManifest, 'apps'>,
  codeDir: string,
  vaultRoot: string,
  options: {
    guard?: () => void | Promise<void>
    signal?: AbortSignal
    release?: { root: string; commit: string; sourcePath: string }
  } = {},
): Promise<string[]> {
  const apps = manifest.apps ?? []
  if (!apps.length) return []
  for (const app of apps) {
    if (!isAppBundlePath(basename(app)))
      throw new CapabilityError('BAD_REQUEST', `${app} is not a vault app's folder`)
  }
  return publishApps(apps, codeDir, vaultRoot, options)
}
