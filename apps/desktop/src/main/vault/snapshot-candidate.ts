import { createHash } from 'node:crypto'
import { serialize } from 'node:v8'
import type { VaultSnapshot } from '@holi/shared'
import { snapshotProfileEnabled } from '../snapshot-profile'

export function snapshotCandidateEnabled(): boolean {
  return process.env.HOLI_SNAPSHOT_CANDIDATE === '1' && snapshotProfileEnabled
}

const evidence = new WeakMap<VaultSnapshot, { complete: boolean; fingerprint: string }>()

export function rememberSnapshotEvidence(
  snapshot: VaultSnapshot,
  digests: ReadonlyMap<string, string>,
  complete: boolean,
): void {
  try {
    const hash = createHash('sha256').update(serialize(snapshot))
    for (const [path, digest] of [...digests].sort(([a], [b]) => a.localeCompare(b))) {
      const p = Buffer.from(path)
      const d = Buffer.from(digest)
      hash
        .update(String(p.length))
        .update(':')
        .update(p)
        .update(String(d.length))
        .update(':')
        .update(d)
    }
    evidence.set(snapshot, { complete, fingerprint: hash.digest('hex') })
  } catch {
    evidence.set(snapshot, { complete: false, fingerprint: '' })
  }
}

export function createSnapshotPublication(): (
  runtime: object,
  recipient: object | null,
  snapshot: VaultSnapshot,
  force: boolean,
  send: () => void,
) => boolean {
  const publications = new WeakMap<object, { recipient: object; fingerprint: string }>()
  return (runtime, recipient, snapshot, force, send) => {
    if (!recipient) {
      publications.delete(runtime)
      return false
    }
    const item = evidence.get(snapshot)
    const previous = publications.get(runtime)
    if (
      item?.complete &&
      !force &&
      previous?.recipient === recipient &&
      previous.fingerprint === item.fingerprint
    )
      return false
    if (!item?.complete) publications.delete(runtime)
    try {
      send()
    } catch (error) {
      publications.delete(runtime)
      throw error
    }
    if (item?.complete) publications.set(runtime, { recipient, fingerprint: item.fingerprint })
    else publications.delete(runtime)
    return true
  }
}
