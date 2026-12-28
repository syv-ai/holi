import { createHash } from 'node:crypto'
import { compareVersions } from '@holi/shared'
import { readSeedFile, leaveRefused, writeSeedFile } from './files'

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
  const bytes = await readSeedFile(root, SEED_STATE_FILE)
  if (bytes === null) return { files: {} }
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw damagedState('contains invalid UTF-8')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw damagedState('contains invalid JSON')
  }
  if (!isObject(parsed) || !isObject(parsed.files)) throw damagedState('has an invalid shape')
  const state: SeedState = { files: {} }
  for (const [rel, record] of Object.entries(parsed.files)) {
    if (!isObject(record) || typeof record.sha !== 'string' || typeof record.text !== 'string')
      throw damagedState(`has a malformed record for ${rel}`)
    if (!/^[a-f0-9]{64}$/.test(record.sha) || record.sha !== sha256(record.text))
      throw damagedState(`has an inconsistent hash for ${rel}`)
    state.files[rel] = { sha: record.sha, text: record.text }
  }
  if (parsed.plugins !== undefined) {
    if (!Array.isArray(parsed.plugins) || !parsed.plugins.every((id) => typeof id === 'string'))
      throw damagedState('has malformed plugin metadata')
    state.plugins = parsed.plugins
  }
  if (parsed.release !== undefined) {
    if (typeof parsed.release !== 'string') throw damagedState('has malformed release metadata')
    state.release = parsed.release
  }
  return state
}

function damagedState(reason: string): Error {
  return new Error(
    `${SEED_STATE_FILE} is unreadable or damaged (${reason}); repair or remove this file before recording seed state.`,
  )
}

async function writeSeedState(root: string, state: SeedState): Promise<void> {
  await leaveRefused(root, () =>
    writeSeedFile(root, SEED_STATE_FILE, JSON.stringify(state, null, 2) + '\n'),
  )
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
