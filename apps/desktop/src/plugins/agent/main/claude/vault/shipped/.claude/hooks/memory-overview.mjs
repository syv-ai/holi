#!/usr/bin/env node

import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const root = process.env.CLAUDE_PROJECT_DIR || process.cwd()
const MEMORY_DIR = join(root, '.holi/memory')

const CAP = 3000

const README_LINES = 15
const README_CAP = 1200

function readOr(path) {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

function memoryFiles(dir, prefix = '.holi/memory') {
  const out = { personal: [], shared: [] }
  let entries
  try {
    entries = readdirSync(dir).sort()
  } catch {
    return out
  }
  for (const name of entries) {
    const abs = join(dir, name)
    let stat
    try {
      stat = lstatSync(abs)
    } catch {
      continue
    }
    if (stat.isSymbolicLink()) continue
    if (stat.isDirectory()) {
      const inner = memoryFiles(abs, `${prefix}/${name}`)
      out.personal = out.personal.concat(inner.personal)
      out.shared = out.shared.concat(inner.shared)
    } else if (name.endsWith('.md')) {
      const entry = { path: `${prefix}/${name}`, abs }
      if (name.includes('.local.')) out.personal.push(entry)
      else if (entry.path !== '.holi/memory/index.md') out.shared.push(entry)
    }
  }
  return out
}

function scalar(raw) {
  const quoted = /^(?:"([^"\\]*)"|'([^']*)')(?:[ \t]+#.*)?$/.exec(raw)
  if (quoted) return (quoted[1] ?? quoted[2]).trim() || null
  const plain = raw.replace(/(?:^|[ \t]+)#.*$/, '').trim()
  if (plain === '') return null
  if (/^[-?:,[\]{}#&*!|>'"%@`]/.test(plain) || /:(?:[ \t]|$)/.test(plain)) return undefined
  return plain
}

function frontmatter(text, path) {
  const normalized = (text ?? '').replace(/\r\n/g, '\n')
  const fields = new Map()
  let complete = true
  let body = normalized
  if (normalized.startsWith('---\n')) {
    const end = normalized.indexOf('\n---', 3)
    if (end === -1) complete = false
    else {
      const after = normalized.indexOf('\n', end + 1)
      body = after === -1 ? '' : normalized.slice(after + 1)
      for (const line of normalized.slice(4, end).split('\n')) {
        if (/^[ \t]*(?:#.*)?$/.test(line)) continue
        const m = /^([A-Za-z_][\w-]*):(?:[ \t]+(.*))?$/.exec(line)
        if (!m || fields.has(m[1])) {
          complete = false
          continue
        }
        const value = scalar(m[2] ?? '')
        if (value === undefined) complete = false
        fields.set(m[1], value === undefined ? m[2].trim() : value)
      }
    }
  }
  const value = (key) => fields.get(key) ?? null
  const h1 = /^\s*#\s+(.+?)\s*$/m.exec(body)
  const name = (path.split('/').at(-1) ?? path).replace(/\.md$/i, '')
  return {
    title: value('title') ?? h1?.[1] ?? name,
    description: value('description'),
    expires: value('expires'),
    complete,
  }
}

function expiry(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(value ?? '')
  if (!m) return null
  const [y, mo, d] = [Number(m[1]), Number(m[2]) - 1, Number(m[3])]
  const day = new Date(y, mo, d)
  if (day.getMonth() !== mo || day.getDate() !== d) return null
  if (m[4] === undefined) return new Date(y, mo, d + 1)
  const [h, min, sec] = [Number(m[4]), Number(m[5]), Number(m[6] ?? 0)]
  if (h > 23 || min > 59 || sec > 59) return null
  return new Date(y, mo, d, h, min, sec)
}

function readmeSection() {
  const text = readOr(join(root, 'README.md'))
  if (text === null) return 'This vault has no README.md.\n'
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  while (lines.length > 0 && lines[0].trim() === '') lines.shift()
  while (lines.length > 0 && lines.at(-1).trim() === '') lines.pop()
  if (lines.length === 0) return "This vault's README.md is empty.\n"
  const kept = []
  let size = 0
  for (const line of lines.slice(0, README_LINES)) {
    if (size + line.length + 1 > README_CAP) {
      if (kept.length === 0) kept.push(line.slice(0, README_CAP))
      break
    }
    kept.push(line)
    size += line.length + 1
  }
  const cut = kept.length < lines.length || kept[0] !== lines[0]
  const out = ["# This vault's README.md", '', ...kept]
  if (cut) out.push('', '…cut here. The rest is in `README.md`.')
  return `${out.join('\n')}\n`
}

try {
  statSync(root)
} catch {
  process.exit(0)
}
const readme = readmeSection()

const index = readOr(join(MEMORY_DIR, 'index.md'))
const { personal: personalFiles, shared } = memoryFiles(MEMORY_DIR)

const now = new Date()
const personal = []
for (const file of personalFiles) {
  const meta = { ...file, ...frontmatter(readOr(file.abs), file.path) }
  const ends = expiry(meta.expires)
  if (ends !== null && now >= ends && meta.complete) continue
  personal.push({ ...meta, expires: ends === null ? null : meta.expires })
}

function workLogs() {
  let names
  try {
    names = readdirSync(join(root, '.holi/state/log'))
  } catch {
    return []
  }
  const pad = (n) => String(n).padStart(2, '0')
  const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
  const days = names
    .map((n) => /^(\d{4}-\d{2}-\d{2})\.local\.md$/.exec(n)?.[1])
    .filter((d) => d !== undefined && d <= today)
    .sort()
  const out = []
  if (days.at(-1) === today) out.push({ day: days.pop(), label: 'today' })
  if (days.length > 0) out.push({ day: days.at(-1), label: 'previous' })
  return out.map(({ day, label }) => `\`.holi/state/log/${day}.local.md\` (${label})`)
}
const logs = workLogs()

function pluginSwitches(text) {
  const out = new Map()
  if (text === null) return out
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const start = lines.findIndex((l) => /^plugins:/.test(l))
  if (start === -1) return out
  const entry = /^\s*([a-z][a-z0-9-]*)\s*:\s*(true|false)\s*$/
  const rest = lines[start]
    .slice('plugins:'.length)
    .replace(/(?:^|\s)#.*$/, '')
    .trim()
  if (rest !== '') {
    const flow = /^\{(.*)\}$/.exec(rest)
    for (const part of flow === null ? [] : flow[1].split(',')) {
      const m = entry.exec(part)
      if (m) out.set(m[1], m[2] === 'true')
    }
    return out
  }
  for (const line of lines.slice(start + 1)) {
    if (/^\s*(?:#.*)?$/.test(line)) continue
    if (!/^\s/.test(line)) break
    const m = entry.exec(line.replace(/\s#.*$/, ''))
    if (m) out.set(m[1], m[2] === 'true')
  }
  return out
}

function communityPlugins() {
  let ids
  try {
    ids = readdirSync(join(root, '.holi/plugins')).sort()
  } catch {
    return null
  }
  const pins = []
  for (const id of ids) {
    if (!/^[a-z][a-z0-9-]*$/.test(id)) continue
    const file = join(root, '.holi/plugins', id, 'manifest.json')
    try {
      if (!lstatSync(file).isFile()) continue
    } catch {
      continue
    }
    let pin
    try {
      pin = JSON.parse(readOr(file) ?? 'null')
    } catch {
      continue
    }
    if (pin === null || typeof pin !== 'object' || pin.id !== id) continue
    const bin =
      pin.bin !== null && typeof pin.bin === 'object' && !Array.isArray(pin.bin)
        ? Object.keys(pin.bin).filter((name) => /^[a-z0-9][a-z0-9._-]*$/.test(name))
        : []
    const cliVerbs = pin.cli !== null && typeof pin.cli === 'object' ? pin.cli.verbs : null
    const verbs =
      cliVerbs !== null && typeof cliVerbs === 'object' && !Array.isArray(cliVerbs)
        ? Object.keys(cliVerbs).filter((verb) => /^[a-z][a-z0-9-]*$/.test(verb))
        : []
    pins.push({ id, bin, verbs })
  }
  if (pins.length === 0) return null
  const committed = pluginSwitches(readOr(join(root, '.holi/settings/plugins.yaml')))
  const local = pluginSwitches(readOr(join(root, '.holi/settings/plugins.local.yaml')))
  const state = (id) => (committed.get(id) === true ? 'on' : 'off in this vault')
  const where = "Holi's settings, under Plugins"
  const hostState =
    state('community') === 'on' && local.get('community') === false
      ? 'off on this machine'
      : state('community')
  if (hostState !== 'on') {
    return `Community plugins: ${pins.map((p) => p.id).join(', ')}, none running: community plugins are ${hostState}. Turned on in ${where}.`
  }
  const each = pins.map(({ id, bin, verbs }) => {
    const s = state(id)
    if (s !== 'on') return `${id} (${s})`
    const gives = [
      ...(bin.length > 0 ? [`commands: ${bin.join(', ')}`] : []),
      ...(verbs.length > 0 ? [`verbs: holi plugin ${id} ${verbs.join('|')}`] : []),
    ]
    return gives.length === 0 ? `${id} (on)` : `${id} (on, ${gives.join('; ')})`
  })
  return `Community plugins: ${each.join(', ')}. Turned on and off in ${where}.`
}
const plugins = communityPlugins()

function capped(text) {
  if (text.length <= CAP) return text
  const pointer = '\n…truncated. The whole list is in `.holi/memory/index.md`.\n'
  return text.slice(0, CAP - pointer.length) + pointer
}

if (index === null && personal.length === 0 && shared.length === 0 && logs.length === 0) {
  process.stdout.write(plugins === null ? readme : `${readme}\n${capped(`${plugins}\n`)}`)
  process.exit(0)
}

function indexSections(text) {
  const sections = []
  let current = null
  for (const line of (text ?? '').split('\n')) {
    const heading = /^##\s+(.+?)\s*$/.exec(line)
    if (heading) {
      current = { type: heading[1], lines: [] }
      sections.push(current)
    } else if (line.startsWith('- ') && current) {
      const stamp = /^- \[\[.*?\]\] \(expires ([^)]+)\)/.exec(line)?.[1]
      const ends = stamp === undefined ? null : expiry(stamp)
      if (ends === null || now < ends) current.lines.push(line)
    }
  }
  return sections.filter((s) => s.lines.length > 0)
}

const sections = indexSections(index)

async function lintCount() {
  try {
    const { lintVault } = await import(new URL('../skills/memory/lint.mjs', import.meta.url).href)
    return lintVault(root).length
  } catch {
    return 0
  }
}

const findings = await lintCount()
const total = sections.reduce((n, s) => n + s.lines.length, 0)

function recent() {
  try {
    const out = execFileSync(
      'git',
      ['log', '--format=%ad %s', '--date=short', '-n', '3', '--', '.holi/memory/'],
      { cwd: root, encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] },
    )
    return out.split('\n').filter((l) => l.trim() !== '')
  } catch {
    return []
  }
}

function render({ descriptions }) {
  const strip = (line) =>
    descriptions ? line : line.replace(/^(- \[\[.*?\]\](?: \([^)]*\))?)\s+—\s+.*$/, '$1')
  const count = index === null ? shared.length : total
  const out = [
    `# This vault's memory (${count} shared${personal.length > 0 ? `, ${personal.length} personal` : ''})`,
  ]

  if (findings > 0) {
    out.push(
      '',
      `${findings} memory lint finding(s): run \`node .claude/skills/memory/lint.mjs\` to list them, as proposals.`,
    )
  }

  if (plugins !== null) out.push('', plugins)

  if (sections.length > 0) {
    out.push('', `Types in use: ${sections.map((s) => `${s.type} (${s.lines.length})`).join(', ')}`)
    for (const section of sections) {
      out.push('', `## ${section.type}`, '', ...section.lines.map(strip))
    }
  }

  if (personal.length > 0) {
    out.push('', '## personal (this machine only, never committed)', '')
    for (const { path, title, description, expires } of personal) {
      const until = expires === null ? '' : ` (expires ${expires})`
      const line = `- [[${path}|${title}]]${until}${description ? ` — ${description}` : ''}`
      out.push(strip(line))
    }
  }

  if (index === null && shared.length > 0) {
    out.push(
      '',
      `${shared.length} shared memory file(s) are present but \`.holi/memory/index.md\` has not been generated yet. Read \`.holi/memory/\` directly; Holi will write the index on the next commit that touches one.`,
    )
  }

  if (logs.length > 0) {
    out.push('', `Work log (this machine): ${logs.join(', ')}. Read it when asked what was done.`)
  }

  const log = recent()
  if (log.length > 0) out.push('', '## recent', '', ...log.map((l) => `- ${l}`))

  const legacy = ['MEMORY.md', 'USER.local.md'].filter((name) => {
    const text = readOr(join(root, name))
    return text !== null && text.trim() !== ''
  })
  if (legacy.length > 0) {
    out.push(
      '',
      `This vault also has ${legacy.map((n) => `\`${n}\``).join(' and ')} in the older shape. Still read, never moved unasked; worth splitting into \`.holi/memory/\` when the user asks.`,
    )
  }

  return `${out.join('\n')}\n`
}

let text = render({ descriptions: true })
if (text.length > CAP) text = render({ descriptions: false })
text = capped(text)

process.stdout.write(`${readme}\n${text}`)
process.exit(0)
