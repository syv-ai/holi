import { SCRATCHPAD_PATH, VAULT_MARKER_FILE } from '@holi/shared'
import {
  askGitOnce,
  createSeedFile,
  isBehindRefusedLink,
  isRefusedLink,
  leadsToFile,
  leaveRefused,
  readSeedText,
  readSeedToChange,
  SeedFileError,
  seedEntryExists,
  writeSeedFile,
  type AskGit,
} from './files'
import { readSeedState, recordPlugins, recordRelease, recordSeeded } from './state'
import type { MergeFile, SeedContribution, SeedResult } from './types'

function tables(contributions: readonly SeedContribution[]) {
  const owner = new Map<string, string>()
  const claim = (rel: string, id: string) => {
    const prior = owner.get(rel)
    if (prior !== undefined) throw new Error(`${rel} is seeded by both ${prior} and ${id}`)
    owner.set(rel, id)
  }
  const once: [string, string | Uint8Array][] = []
  const shipped: [string, string, string][] = []
  const merged: [string, MergeFile][] = []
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

type Beside = { path: string; merge: MergeFile }

const besideOf = (contributions: readonly SeedContribution[], rel: string): Beside | undefined =>
  contributions.find((c) => c.besideLink?.[rel] !== undefined)?.besideLink?.[rel]

export async function mergedFileInUse(
  root: string,
  contributions: readonly SeedContribution[],
  rel: string,
  askGit?: AskGit,
): Promise<string> {
  const beside = besideOf(contributions, rel)
  if (beside === undefined || !(await isBehindRefusedLink(root, rel, askGit))) return rel
  return beside.path
}

export async function runMerges(
  root: string,
  contributions: readonly SeedContribution[],
  pending: ReadonlySet<string> = new Set(),
): Promise<string[]> {
  const written: string[] = []
  const askGit = askGitOnce(root)
  const read = (rel: string) => readSeedText(root, rel, askGit).catch(() => null)
  const has = async (rel: string) =>
    pending.has(rel) ||
    (await readSeedText(root, rel, askGit).then(
      (text) => text !== null,
      (error: unknown) => isRefusedLink(error) && leadsToFile(root, rel),
    ))
  for (const [rel, merge] of tables(contributions).merged) {
    const fragments = contributions.flatMap((c) => c.fragments?.[rel] ?? [])
    const at = await mergedFileInUse(root, contributions, rel, askGit)
    const mergeAt = at === rel ? merge : besideOf(contributions, rel)!.merge
    await leaveRefused(root, async () => {
      let onDisk: Awaited<ReturnType<typeof readSeedToChange>>
      try {
        onDisk = await readSeedToChange(root, at, askGit)
      } catch (error) {
        if (isRefusedLink(error)) throw error
        console.error(`[seed] ${at} could not be read and is left as it is:`, error)
        return
      }
      const next = await mergeAt(onDisk.text, fragments, has, read)
      if (next === null) return
      await writeSeedFile(root, at, next, (entry) => {
        if (!onDisk.isUnchanged(entry)) throw new SeedFileError(at, 'changed while it was merged')
      })
      written.push(at)
    })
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
  let creating = false
  await leaveRefused(root, async () => {
    creating = !(await seedEntryExists(root, VAULT_MARKER_FILE))
  })
  let baseline: string[] | undefined
  const readable = await leaveRefused(root, async () => {
    baseline = (await readSeedState(root)).plugins
  })
  const ids = [...plugins, ...shipped.map(([, , id]) => id).filter((id) => id.includes('@'))]
  const turnedOn = new Set(
    creating || baseline === undefined ? [] : ids.filter((id) => !baseline?.includes(id)),
  )
  const toShip: [string, string][] = []
  for (const [rel, content, id] of shipped) {
    if (!readable || (!creating && !turnedOn.has(id))) continue
    await leaveRefused(root, async () => {
      if (!(await seedEntryExists(root, rel))) toShip.push([rel, content])
    })
  }

  const written = await runMerges(root, contributions, new Set(toShip.map(([rel]) => rel)))

  for (const [rel, content] of once) {
    await leaveRefused(root, async () => {
      if (await seedEntryExists(root, rel)) return
      if (rel !== SCRATCHPAD_PATH) await writeSeedFile(root, rel, content)
      else if (!(await createSeedFile(root, rel, content))) return
      written.push(rel)
    })
  }

  let shippedAny = false
  for (const [rel, content] of toShip) {
    await leaveRefused(root, async () => {
      if (await seedEntryExists(root, rel)) return
      await writeSeedFile(root, rel, content)
      await recordSeeded(root, rel, content)
      written.push(rel)
      shippedAny = true
    })
  }
  if (readable)
    await leaveRefused(root, async () => {
      if (shippedAny && release !== undefined) await recordRelease(root, release)
      const seen = [...new Set([...(baseline ?? []), ...ids])]
      if (baseline === undefined || seen.length > baseline.length) await recordPlugins(root, seen)
    })
  return { written }
}
