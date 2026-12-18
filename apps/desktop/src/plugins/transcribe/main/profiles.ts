import { createHash, randomBytes } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { CapabilityError, type JsonFileStore } from '../../../main/plugin-api'
import type { GlossaryEntry, MeetingProfile } from '../shared/meeting'

export const DEFAULT_ASR_MODEL = 'syv-transcribe'

/** @public */
export const DEFAULT_PROFILE: MeetingProfile = {
  id: 'default',
  name: 'Default',
  platform: '',
  focus: '',
  ignore: '',
  glossary: [],
  instructions: '',
  language: 'da',
  shareMinutes: false,
  keepAudio: false,
}

export interface ProfilesFile {
  profiles: MeetingProfile[]
}

const MAX_TEXT = 4000
const MAX_NAME = 80
const MAX_GLOSSARY = 200

function bad(message: string): never {
  throw new CapabilityError('BAD_REQUEST', message)
}

function text(raw: Record<string, unknown>, key: string, max = MAX_TEXT): string {
  const value = raw[key] ?? ''
  if (typeof value !== 'string') bad(`${key} must be text`)
  if (value.length > max) bad(`${key} is over ${max} characters`)
  return value
}

function optionalText(raw: Record<string, unknown>, key: string): string | undefined {
  const value = raw[key]
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'string') bad(`${key} must be text`)
  if (value.length > MAX_NAME * 4) bad(`${key} is too long`)
  return value
}

function flag(raw: Record<string, unknown>, key: string): boolean {
  const value = raw[key] ?? false
  if (typeof value !== 'boolean') bad(`${key} must be true or false`)
  return value
}

function glossary(raw: unknown): GlossaryEntry[] {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) bad('glossary must be a list')
  if (raw.length > MAX_GLOSSARY) bad(`glossary has over ${MAX_GLOSSARY} terms`)
  return raw.map((entry: unknown) => {
    if (typeof entry !== 'object' || entry === null) bad('a glossary entry is {term, heardAs}')
    const e = entry as Record<string, unknown>
    const term = typeof e.term === 'string' ? e.term.trim() : ''
    if (term === '' || term.length > MAX_NAME) bad('a glossary term is 1 to 80 characters')
    const heardAs = e.heardAs ?? []
    if (!Array.isArray(heardAs) || heardAs.some((h) => typeof h !== 'string')) {
      bad(`heardAs of ${term} must be a list of text`)
    }
    return { term, heardAs: (heardAs as string[]).map((h) => h.trim()).filter((h) => h !== '') }
  })
}

export function profileParam(raw: unknown): MeetingProfile {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) bad('profile is required')
  const p = raw as Record<string, unknown>
  const name = text(p, 'name', MAX_NAME).trim()
  if (name === '') bad('name is required')
  const language = p.language ?? 'da'
  if (language !== 'da' && language !== 'en' && language !== 'auto') {
    bad('language is da, en or auto')
  }
  const repoPath = optionalText(p, 'repoPath')
  if (repoPath !== undefined && !isAbsolute(repoPath)) bad('repoPath must be an absolute path')
  const mcpConfig = optionalText(p, 'mcpConfig')
  if (mcpConfig !== undefined && (!isAbsolute(mcpConfig) || !mcpConfig.endsWith('.json'))) {
    bad('mcpConfig must be an absolute path to a .json file')
  }
  const id = optionalText(p, 'id')
  if (id !== undefined && !/^[a-z0-9-]{1,40}$/.test(id)) bad('id is lowercase letters and digits')
  const scribeModel = optionalText(p, 'scribeModel')
  const buildModel = optionalText(p, 'buildModel')
  const asrModel = optionalText(p, 'asrModel')
  return {
    id: id ?? randomBytes(4).toString('hex'),
    name,
    platform: text(p, 'platform'),
    ...(repoPath === undefined ? {} : { repoPath }),
    focus: text(p, 'focus'),
    ignore: text(p, 'ignore'),
    glossary: glossary(p.glossary),
    instructions: text(p, 'instructions'),
    language,
    ...(scribeModel === undefined ? {} : { scribeModel }),
    ...(buildModel === undefined ? {} : { buildModel }),
    ...(mcpConfig === undefined ? {} : { mcpConfig }),
    shareMinutes: flag(p, 'shareMinutes'),
    keepAudio: flag(p, 'keepAudio'),
    ...(asrModel === undefined ? {} : { asrModel }),
    ...(p.roomDiarize === undefined ? {} : { roomDiarize: flag(p, 'roomDiarize') }),
  }
}

export function parseProfilesFile(raw: unknown): ProfilesFile {
  const list =
    typeof raw === 'object' && raw !== null && Array.isArray((raw as ProfilesFile).profiles)
      ? (raw as ProfilesFile).profiles
      : []
  const named = (p: unknown): unknown =>
    typeof p === 'object' && p !== null && !('id' in p) && 'name' in p && typeof p.name === 'string'
      ? { ...p, id: createHash('sha256').update(p.name).digest('hex').slice(0, 8) }
      : p
  const profiles = list.flatMap((p) => {
    try {
      return [profileParam(named(p))]
    } catch {
      return []
    }
  })
  return { profiles: profiles.length === 0 ? [DEFAULT_PROFILE] : profiles }
}

export interface Profiles {
  list(): Promise<MeetingProfile[]>
  get(id: string): Promise<MeetingProfile>
  save(profile: MeetingProfile): Promise<MeetingProfile>
  delete(id: string): Promise<void>
}

export function createProfiles(store: JsonFileStore<ProfilesFile>): Profiles {
  return {
    list: async () => (await store.read()).profiles,
    async get(id) {
      const found = (await store.read()).profiles.find((p) => p.id === id)
      if (found === undefined) throw new CapabilityError('NOT_FOUND', `no meeting profile ${id}`)
      return found
    },
    async save(profile) {
      await store.update(({ profiles }) => {
        const at = profiles.findIndex((p) => p.id === profile.id)
        return {
          profiles:
            at < 0 ? [...profiles, profile] : profiles.map((p, i) => (i === at ? profile : p)),
        }
      })
      return profile
    },
    async delete(id) {
      await store.update(({ profiles }) => {
        if (!profiles.some((p) => p.id === id)) {
          throw new CapabilityError('NOT_FOUND', `no meeting profile ${id}`)
        }
        return { profiles: profiles.filter((p) => p.id !== id) }
      })
    },
  }
}
