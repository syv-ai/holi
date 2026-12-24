import { lstat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { SCRATCHPAD_PATH, vaultRelPath, VAULT_MARKER_FILE } from '@holi/shared'
import { readIfPresent, writeAtomic } from '../vault-files'
import { GITIGNORE } from './core'
import { readSeedState, recordPlugins, recordRelease, recordSeeded } from './state'
import type { SeedContribution, SeedResult } from './types'

const exists = async (root: string, rel: string): Promise<boolean> =>
  lstat(join(root, rel)).then(
    () => true,
    (error: NodeJS.ErrnoException) => error.code !== 'ENOENT' && error.code !== 'ENOTDIR',
  )

const isLink = (root: string, rel: string): Promise<boolean> =>
  lstat(join(root, rel)).then(
    (entry) => entry.isSymbolicLink(),
    () => false,
  )

function tables(contributions: readonly SeedContribution[]) {
  const owner = new Map<string, string>()
  const claim = (rel: string, id: string) => {
    const prior = owner.get(rel)
    if (prior !== undefined) throw new Error(`${rel} is seeded by both ${prior} and ${id}`)
    owner.set(rel, id)
  }
  const once: [string, string | Uint8Array][] = []
  const shipped: [string, string, string][] = []
  const merged: [string, NonNullable<SeedContribution['merge']>[string]][] = []
  for (const c of contributions) {
    for (const [rel, merge] of Object.entries(c.merge ?? {})) {
      claim(rel, c.id)
      merged.push([rel, merge])
    }
    for (const [rel, content] of Object.entries(c.once)) {
      claim(rel, c.id)
      once.push([rel, content])
    }
    for (const [rel, content] of Object.entries(c.shipped)) {
      claim(rel, c.id)
      shipped.push([rel, content, seedId(contributions, c, rel)])
    }
  }
  return { once, shipped, merged }
}

const under = (rel: string, prefixes: readonly string[] | undefined): boolean =>
  prefixes?.some((prefix) => rel.startsWith(prefix)) ?? false

function seedId(
  contributions: readonly SeedContribution[],
  c: SeedContribution,
  rel: string,
): string {
  const owner = contributions.find((o) => o !== c && under(rel, o.owns))
  return owner === undefined ? c.id : `${c.id}@${owner.id}`
}

export const seededPaths = (c: SeedContribution): string[] => [
  ...Object.keys(c.merge ?? {}),
  ...Object.keys(c.once),
  ...Object.keys(c.shipped),
  ...Object.keys(c.fragments ?? {}),
]

export function withoutOwned(c: SeedContribution, prefixes: readonly string[]): SeedContribution {
  if (prefixes.length === 0) return c
  const keep = <T>(table: Record<string, T>): Record<string, T> =>
    Object.fromEntries(Object.entries(table).filter(([rel]) => !under(rel, prefixes)))
  return {
    ...c,
    once: keep(c.once),
    shipped: keep(c.shipped),
    ...(c.fragments === undefined ? {} : { fragments: keep(c.fragments) }),
  }
}

export function shippedFiles(contributions: readonly SeedContribution[]): [string, string][] {
  return tables(contributions).shipped.map(([rel, content]) => [rel, content])
}

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

async function readText(root: string, rel: string): Promise<string | null> {
  if (rel === GITIGNORE && (await isLink(root, rel)))
    throw new Error(`${rel} is a link, which git does not follow`)
  const bytes = await readIfPresent(root, vaultRelPath(rel))
  return bytes === null ? null : utf8.decode(bytes)
}

export async function runMerges(
  root: string,
  contributions: readonly SeedContribution[],
  pending: ReadonlySet<string> = new Set(),
): Promise<string[]> {
  const written: string[] = []
  const read = (rel: string) => readText(root, rel).catch(() => null)
  const has = async (rel: string) => pending.has(rel) || (await read(rel)) !== null
  for (const [rel, merge] of tables(contributions).merged) {
    const fragments = contributions.flatMap((c) => c.fragments?.[rel] ?? [])
    let onDisk: string | null
    try {
      onDisk = await readText(root, rel)
    } catch (error) {
      console.error(`[seed] ${rel} could not be read and is left as it is:`, error)
      continue
    }
    const next = await merge(onDisk, fragments, has, read)
    if (next === null) continue
    await writeAtomic(root, vaultRelPath(rel), next)
    written.push(rel)
  }
  return written
}

export async function ensureSeeded(
  root: string,
  contributions: readonly SeedContribution[],
  plugins: readonly string[] = [],
  release?: string,
): Promise<SeedResult> {
  const { once, shipped } = tables(contributions)
  const creating = !(await exists(root, VAULT_MARKER_FILE))
  const baseline = (await readSeedState(root)).plugins
  const ids = [...plugins, ...shipped.map(([, , id]) => id).filter((id) => id.includes('@'))]
  const turnedOn = new Set(
    creating || baseline === undefined ? [] : ids.filter((id) => !baseline.includes(id)),
  )
  const toShip = shipped.filter(([, , id]) => creating || turnedOn.has(id))

  const written = await runMerges(root, contributions, new Set(toShip.map(([rel]) => rel)))

  for (const [rel, content] of once) {
    if (await exists(root, rel)) continue
    if (rel !== SCRATCHPAD_PATH) {
      await writeAtomic(root, vaultRelPath(rel), content)
      written.push(rel)
      continue
    }
    try {
      await writeFile(join(root, SCRATCHPAD_PATH), content, { flag: 'wx' })
      written.push(rel)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }

  let shippedAny = false
  for (const [rel, content] of toShip) {
    if (await exists(root, rel)) continue
    await writeAtomic(root, vaultRelPath(rel), content)
    await recordSeeded(root, rel, content)
    written.push(rel)
    shippedAny = true
  }
  if (shippedAny && release !== undefined) await recordRelease(root, release)

  const seen = [...new Set([...(baseline ?? []), ...ids])]
  if (baseline === undefined || seen.length > baseline.length) await recordPlugins(root, seen)
  return { written }
}
