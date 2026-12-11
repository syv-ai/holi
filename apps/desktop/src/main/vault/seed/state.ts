import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { compareVersions, vaultRelPath } from '@holi/shared'
import { writeAtomic } from '../vault-files'

/** @public */
export const SEED_STATE_FILE = '.holi/state/seed-state.local.json'

export interface SeedRecord {
  sha: string
  text: string
}

export interface SeedState {
  files: Record<string, SeedRecord>
  plugins?: string[]
  release?: string
}

export const sha256 = (content: string): string =>
  createHash('sha256').update(content, 'utf8').digest('hex')

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

export async function readSeedState(root: string): Promise<SeedState> {
  const text = await readFile(join(root, SEED_STATE_FILE), 'utf8').catch(() => null)
  const state: SeedState = { files: {} }
  if (text === null) return state
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return state
  }
  if (!isObject(parsed)) return state
  if (isObject(parsed.files)) {
    for (const [rel, record] of Object.entries(parsed.files)) {
      if (isObject(record) && typeof record.sha === 'string' && typeof record.text === 'string') {
        state.files[rel] = { sha: record.sha, text: record.text }
      }
    }
  }
  if (Array.isArray(parsed.plugins)) {
    state.plugins = parsed.plugins.filter((id): id is string => typeof id === 'string')
  }
  if (typeof parsed.release === 'string') state.release = parsed.release
  return state
}

async function writeSeedState(root: string, state: SeedState): Promise<void> {
  await writeAtomic(root, vaultRelPath(SEED_STATE_FILE), JSON.stringify(state, null, 2) + '\n')
}

export async function recordSeeded(root: string, rel: string, content: string): Promise<void> {
  const state = await readSeedState(root)
  state.files[rel] = { sha: sha256(content), text: content }
  await writeSeedState(root, state)
}

export async function recordPlugins(root: string, ids: readonly string[]): Promise<void> {
  const state = await readSeedState(root)
  state.plugins = [...new Set(ids)].sort()
  await writeSeedState(root, state)
}

export async function recordRelease(root: string, release: string): Promise<void> {
  const state = await readSeedState(root)
  if (state.release !== undefined && compareVersions(release, state.release) <= 0) return
  state.release = release
  await writeSeedState(root, state)
}

export const untouched = (record: SeedRecord | undefined, onDisk: string): boolean =>
  record !== undefined && record.sha === sha256(onDisk)
