import { readFile, stat } from 'node:fs/promises'
import { createReadStream, type BigIntStats } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import {
  appBundleOf,
  isKeepFile,
  isLocalOnlyPath,
  ICONS_FILE,
  ICONS_LOCAL_FILE,
  resolveIconMap,
  type SnapshotClaim,
  type VaultSnapshot,
} from '@holi/shared'
import { recordSnapshotMetric, snapshotProfileEnabled } from '../snapshot-profile'
import { rememberSnapshotEvidence, snapshotCandidateEnabled } from './snapshot-candidate'

import { ignoredPaths } from './git-ignored'
import { isNonContentPath, listFiles } from './vault-files'

export type { VaultSnapshot } from '@holi/shared'

export interface ScanClaim extends SnapshotClaim {
  plugin: string
}

export function isMarkdownNotePath(path: string): boolean {
  return path.endsWith('.md')
}

export function isOrdinaryNotePath(
  path: string,
  claims: readonly Pick<SnapshotClaim, 'match'>[],
  includeHidden = false,
): boolean {
  return (
    isMarkdownNotePath(path) &&
    !isLocalOnlyPath(path) &&
    (includeHidden || !path.split('/').some((part) => part.startsWith('.'))) &&
    appBundleOf(path) === null &&
    !claims.some((claim) => claim.match(path))
  )
}

function isDaily(text: string): boolean {
  const normalized = text.replace(/\r\n/g, '\n')
  if (!normalized.startsWith('---\n')) return false
  const end = normalized.indexOf('\n---', 3)
  if (end === -1) return false
  return /^type:[ \t]*daily-note[ \t]*$/m.test(normalized.slice(4, end + 1))
}

export async function scanVault(
  root: string,
  claims: readonly ScanClaim[],
): Promise<VaultSnapshot> {
  const started = snapshotProfileEnabled ? performance.now() : null
  let complete = true
  const incomplete = snapshotCandidateEnabled()
    ? () => {
        complete = false
      }
    : undefined
  const digests = new Map<string, string>()
  const snapshot: VaultSnapshot = {
    docs: [],
    claimed: Object.fromEntries(claims.map((c) => [c.plugin, { items: [], broken: [] }])),
    files: [],
    dirs: [],
    icons: {},
    ignored: [],
  }

  const iconJson = await Promise.all(
    [ICONS_FILE, ICONS_LOCAL_FILE].map((rel) =>
      readFile(`${root}/${rel}`, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') incomplete?.()
        return null
      }),
    ),
  )
  snapshot.icons = resolveIconMap(iconJson[0] ?? null, iconJson[1] ?? null).icons

  const all = (await listFiles(root, '', incomplete)).filter((rel) => !isNonContentPath(rel))

  const dirs = new Set<string>()
  for (const rel of all) {
    const parts = rel.split('/')
    parts.pop()
    let acc = ''
    for (const seg of parts) {
      acc = acc ? `${acc}/${seg}` : seg
      dirs.add(acc)
    }
  }
  snapshot.dirs = [...dirs]

  snapshot.ignored = await ignoredPaths(root, [...all, ...snapshot.dirs], incomplete)

  for (const path of all) {
    if (isKeepFile(path)) continue

    let after: BigIntStats | null = null
    const observe = async () =>
      stat(`${root}/${path}`, { bigint: true }).catch(() => {
        incomplete?.()
        return null
      })
    const before = snapshotCandidateEnabled() ? await observe() : null
    const remember = async (digest: string, bytes: bigint) => {
      after = await observe()
      if (
        before &&
        after &&
        before.isFile() &&
        after.isFile() &&
        before.dev === after.dev &&
        before.ino === after.ino &&
        before.size === after.size &&
        after.size === bytes &&
        before.mtimeNs === after.mtimeNs &&
        before.ctimeNs === after.ctimeNs
      ) {
        digests.set(path, digest)
      } else incomplete?.()
    }
    const version = () =>
      snapshotCandidateEnabled() ? { contentVersion: digests.get(path) ?? randomUUID() } : {}
    const mtime = () =>
      (snapshotCandidateEnabled() && after ? Promise.resolve(after) : stat(`${root}/${path}`))
        .then((s) => s.mtime.toISOString())
        .catch(() => {
          incomplete?.()
          return new Date(0).toISOString()
        })

    const claim = path.endsWith('.md') ? claims.find((c) => c.match(path)) : undefined

    if (claim === undefined && (!path.endsWith('.md') || isLocalOnlyPath(path))) {
      if (snapshotCandidateEnabled()) {
        try {
          const hash = createHash('sha256')
          let bytes = 0n
          for await (const chunk of createReadStream(`${root}/${path}`)) {
            hash.update(chunk)
            bytes += BigInt(chunk.length)
          }
          await remember(hash.digest('hex'), bytes)
        } catch {
          incomplete?.()
        }
      }
      snapshot.files.push({ path, updatedAt: await mtime(), ...version() })
      continue
    }

    let text: string | null
    if (snapshotCandidateEnabled()) {
      const raw = await readFile(`${root}/${path}`).catch(() => null)
      text = raw?.toString('utf8') ?? null
      if (raw !== null)
        await remember(createHash('sha256').update(raw).digest('hex'), BigInt(raw.length))
    } else text = await readFile(`${root}/${path}`, 'utf8').catch(() => null)
    if (text === null) {
      incomplete?.()
      continue
    }

    if (claim !== undefined) {
      const into = snapshot.claimed[claim.plugin]!
      try {
        into.items.push(claim.parse(text, path))
      } catch (err) {
        into.broken.push({ path, error: err instanceof Error ? err.message : String(err) })
      }
      continue
    }

    if (!isOrdinaryNotePath(path, claims, true)) {
      snapshot.files.push({ path, updatedAt: await mtime(), ...version() })
      continue
    }
    snapshot.docs.push({
      path,
      kind: isDaily(text) ? 'daily' : 'note',
      updatedAt: await mtime(),
      ...version(),
    })
  }

  if (snapshotCandidateEnabled()) rememberSnapshotEvidence(snapshot, digests, complete)
  if (started !== null) recordSnapshotMetric('scans', performance.now() - started)
  return snapshot
}
