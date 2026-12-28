import { createHash } from 'node:crypto'
import { compareVersions } from '@holi/shared'
import { isRefusedLink, leaveRefused, readSeedText, SeedFileError, writeSeedFile } from './files'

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
  const text = await readSeedText(root, SEED_STATE_FILE).catch((error: unknown) => {
    if (isRefusedLink(error)) return null
    const { code, message } = error as NodeJS.ErrnoException
    throw new SeedFileError(SEED_STATE_FILE, 'could not be read (' + (code ?? message) + ')')
  })
  if (text === null) return { files: {} }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw damagedState('contains invalid JSON')
  }
  validateState(parsed)
  return parsed
}

function validateState(parsed: unknown): asserts parsed is SeedState {
  if (!isObject(parsed) || !isObject(parsed.files)) throw damagedState('has an invalid shape')
  for (const record of Object.values(parsed.files)) {
    if (!isObject(record) || typeof record.sha !== 'string' || typeof record.text !== 'string')
      throw damagedState('has a malformed file record')
    if (record.sha !== sha256(record.text)) throw damagedState('has an inconsistent file hash')
  }
  if (parsed.plugins !== undefined) {
    if (!Array.isArray(parsed.plugins) || !parsed.plugins.every((id) => typeof id === 'string'))
      throw damagedState('has malformed plugin metadata')
  }
  if (parsed.release !== undefined && typeof parsed.release !== 'string')
    throw damagedState('has malformed release metadata')
}

function damagedState(reason: string): SeedFileError {
  return new SeedFileError(
    SEED_STATE_FILE,
    reason + '. Repair it or restore a backup before updating skills',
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
