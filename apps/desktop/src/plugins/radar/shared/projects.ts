/**
 * The person's projects and people (docs/features/radar.md, Projects and
 * people): one YAML file in the vault, `Radar/radar.yaml`, the only thing
 * Radar asks to be told once. A project names what belongs to it (repos,
 * working folders, mail domains, Discord channels, words in a meeting's or an
 * item's title); a person names the spellings that are them (a GitHub login,
 * an address, a Discord name). Everything else is matched from those.
 *
 * Nothing here throws: a value that is wrong is dropped with a warning, so a
 * typo never takes Radar with it. Pure and browser-safe.
 */
import { isSeq, parse as parseYaml, parseDocument } from 'yaml'

export const PROJECTS_FILE = 'Radar/radar.yaml'

export const PROJECTS_TEMPLATE = `# Radar's projects and people (docs/features/radar.md).
# Every field is optional. Radar matches an item to the first project that
# claims it, and counts your time in a repo or folder towards its project.
projects:
  - name: Example
    # GitHub repositories, owner/name.
    repos: []
    # Folders on this machine you work in outside a repo.
    folders: []
    # Mail from these domains or addresses (kunde.dk, anna@kunde.dk).
    mail: []
    # Discord channel ids.
    discord: []
    # Words in a meeting's or an item's title.
    keywords: []
    # Folders in this vault whose tasks and notes are this project's.
    vault: []

# One person, however they are spelled: a GitHub login, an address, a name.
people:
  - name: Example Person
    aliases: []
`

interface Project {
  name: string
  repos: string[]
  folders: string[]
  mail: string[]
  discord: string[]
  keywords: string[]
  vault: string[]
}

interface Person {
  name: string
  aliases: string[]
}

export interface RadarConfig {
  projects: Project[]
  people: Person[]
  warnings: string[]
}

export const EMPTY_CONFIG: RadarConfig = { projects: [], people: [], warnings: [] }

const strings = (v: unknown): string[] =>
  Array.isArray(v)
    ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim())
    : []

export function parseRadarConfig(text: string | null): RadarConfig {
  if (text === null) return EMPTY_CONFIG
  let raw: unknown
  try {
    raw = parseYaml(text)
  } catch (e) {
    return { ...EMPTY_CONFIG, warnings: [`${PROJECTS_FILE} is not YAML: ${(e as Error).message}`] }
  }
  const r = (raw ?? {}) as Record<string, unknown>
  const warnings: string[] = []
  const projects: Project[] = []
  for (const p of Array.isArray(r['projects']) ? r['projects'] : []) {
    const o = (p ?? {}) as Record<string, unknown>
    const name = typeof o['name'] === 'string' ? o['name'].trim() : ''
    if (name === '') {
      warnings.push('A project has no name')
      continue
    }
    if (projects.some((x) => x.name === name)) {
      warnings.push(`Two projects are called ${name}`)
      continue
    }
    projects.push({
      name,
      repos: strings(o['repos']).map((x) => x.toLowerCase()),
      folders: strings(o['folders']).map((x) => x.replace(/\/+$/, '')),
      mail: strings(o['mail']).map((x) => x.toLowerCase()),
      discord: strings(o['discord']),
      keywords: strings(o['keywords']).map((x) => x.toLowerCase()),
      vault: strings(o['vault']).map((x) => x.replace(/^\/+|\/+$/g, '')),
    })
  }
  const people: Person[] = []
  for (const p of Array.isArray(r['people']) ? r['people'] : []) {
    const o = (p ?? {}) as Record<string, unknown>
    const name = typeof o['name'] === 'string' ? o['name'].trim() : ''
    if (name === '') continue
    people.push({ name, aliases: strings(o['aliases']).map((x) => x.toLowerCase()) })
  }
  return { projects, people, warnings }
}

/** What an item or a stretch of work says about where it belongs. */
export interface Clues {
  repo?: string
  /** A working folder on this machine. */
  folder?: string
  /** A vault path. */
  path?: string
  /** A sender's address. */
  email?: string
  channel?: string
  title?: string
}

const words = (title: string): string => ` ${title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ')} `

/** The project these clues belong to, or null. The strongest clue wins:
 *  a repository, then a folder, then an address or channel, then a word. */
export function projectOf(config: RadarConfig, c: Clues): string | null {
  const { projects } = config
  const repo = c.repo?.toLowerCase()
  if (repo !== undefined) {
    const hit = projects.find((p) => p.repos.includes(repo))
    if (hit !== undefined) return hit.name
  }
  if (c.folder !== undefined) {
    // A folder may be written from the home folder: ~/Developer/app.
    const forms = [c.folder, c.folder.replace(/^\/Users\/[^/]+/, '~')]
    const hit = projects.find((p) =>
      p.folders.some((d) => forms.some((f) => f === d || f.startsWith(`${d}/`))),
    )
    if (hit !== undefined) return hit.name
  }
  if (c.path !== undefined) {
    const path = c.path
    const hit = projects.find((p) => p.vault.some((v) => path === v || path.startsWith(`${v}/`)))
    if (hit !== undefined) return hit.name
  }
  if (c.email !== undefined) {
    const email = c.email.toLowerCase()
    const domain = email.split('@')[1] ?? ''
    const hit = projects.find((p) => p.mail.some((m) => m === email || m === domain))
    if (hit !== undefined) return hit.name
  }
  if (c.channel !== undefined) {
    const hit = projects.find((p) => p.discord.includes(c.channel!))
    if (hit !== undefined) return hit.name
  }
  if (c.title !== undefined) {
    const t = words(c.title)
    const hit = projects.find((p) => p.keywords.some((k) => t.includes(` ${k} `)))
    if (hit !== undefined) return hit.name
  }
  return null
}

/** One person's name for any of their spellings, or the spelling itself. */
export function personOf(config: RadarConfig, who: string): string {
  const w = who.trim().toLowerCase()
  const hit = config.people.find((p) => p.name.toLowerCase() === w || p.aliases.includes(w))
  return hit?.name ?? who.trim()
}

/** The file a first approved project starts, with none of the template's
 *  examples. */
const STARTED = `# Radar's projects and people (docs/features/radar.md).
# Radar adds a project here when you approve its suggestion; edit freely.
projects: []
people: []
`

/** The projects file with `project` added at the end of its projects,
 *  everything else in it (comments included) as it was. */
export function addProject(
  text: string | null,
  project: { name: string; repos: string[]; mail: string[]; keywords: string[] },
): string {
  const doc = parseDocument(text ?? STARTED)
  if (doc.errors.length > 0) throw new Error(`${PROJECTS_FILE} is not YAML; fix it first`)
  const entry = {
    name: project.name,
    ...(project.repos.length === 0 ? {} : { repos: project.repos }),
    ...(project.mail.length === 0 ? {} : { mail: project.mail }),
    ...(project.keywords.length === 0 ? {} : { keywords: project.keywords }),
  }
  const list = doc.get('projects')
  if (isSeq(list)) list.add(doc.createNode(entry))
  else doc.set('projects', [entry])
  return doc.toString()
}
