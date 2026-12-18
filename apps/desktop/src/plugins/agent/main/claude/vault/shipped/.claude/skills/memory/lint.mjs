#!/usr/bin/env node

import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const MEMORY_DIR = '.holi/memory'
const MEMORY_INDEX = `${MEMORY_DIR}/index.md`

export function readMemoryFiles(root) {
  const out = []
  const walk = (rel) => {
    let names
    try {
      names = readdirSync(join(root, rel))
    } catch {
      return
    }
    for (const name of names) {
      const path = `${rel}/${name}`
      let stat
      try {
        stat = lstatSync(join(root, path))
      } catch {
        continue
      }
      if (stat.isSymbolicLink()) continue
      if (stat.isDirectory()) walk(path)
      else if (name.endsWith('.md') && path !== MEMORY_INDEX) {
        try {
          out.push({ path, text: readFileSync(join(root, path), 'utf8') })
        } catch {
        }
      }
    }
  }
  walk(MEMORY_DIR)
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

function splitFrontmatter(text) {
  const normalized = text.replace(/\r\n/g, '\n')
  if (!normalized.startsWith('---\n')) return { block: null, body: normalized }
  const end = normalized.indexOf('\n---', 3)
  if (end === -1) return { unclosed: true, body: normalized }
  const after = normalized.indexOf('\n', end + 1)
  return {
    block: normalized.slice(4, end + 1),
    body: after === -1 ? '' : normalized.slice(after + 1),
  }
}

function rawValue(block, key) {
  const m = new RegExp(`^${key}:[ \\t]*(.*?)[ \\t]*$`, 'm').exec(block ?? '')
  return m ? m[1] : null
}

function value(block, key) {
  const raw = rawValue(block, key)
  if (raw === null) return null
  const unquoted = raw.replace(/^(["'])(.*)\1$/, '$2').trim()
  return unquoted === '' ? null : unquoted
}

function breaksYaml(raw) {
  if (raw === null || /^["'|>]/.test(raw)) return false
  return /:(\s|$)/.test(raw)
}

function prose(text) {
  let fence = null
  const kept = []
  for (const line of text.split('\n')) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence === null && marker) fence = marker[0]
    else if (fence !== null && marker?.[0] === fence) fence = null
    else if (fence === null) kept.push(line.replace(/`[^`]*`/g, ''))
  }
  return kept.join('\n')
}

export function linkTargets(text) {
  const out = []
  for (const m of prose(text).matchAll(/\[\[([^\]\n]+)\]\]/g)) {
    const body = m[1].trim()
    const pipe = body.indexOf('|')
    const target = (pipe >= 0 ? body.slice(0, pipe) : body).trim()
    if (target !== '') out.push(target)
  }
  return out
}

function titleOf(block, body, path) {
  const h1 = /^\s*#\s+(.+?)\s*$/m.exec(body)?.[1]
  const name = (path.split('/').at(-1) ?? path).replace(/\.md$/i, '')
  return value(block, 'title') ?? h1 ?? name
}

function normalize(text) {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

const isLocal = (path) => (path.split('/').at(-1) ?? '').includes('.local.')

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

export function lintMemory(files, exists, now = new Date()) {
  const findings = []
  const add = (path, kind, message) => findings.push({ path, kind, message })
  const byDescription = new Map()
  const byTitle = new Map()
  const group = (map, text, path) => {
    if (text === '') return
    const key = `${isLocal(path) ? 'personal' : 'shared'}\n${text}`
    const list = map.get(key)
    if (list) list.push(path)
    else map.set(key, [path])
  }

  for (const { path, text } of files) {
    const fm = splitFrontmatter(text)
    const stamp = value(fm.block, 'expires')
    if (stamp !== null) {
      const ends = expiry(stamp)
      const readable = !['type', 'expires', 'description', 'title'].some((key) =>
        breaksYaml(rawValue(fm.block, key)),
      )
      if (ends === null) {
        add(
          path,
          'expires',
          '`expires` is not `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM`, so it never expires: fix the stamp',
        )
      } else if (now >= ends && readable) {
        if (!isLocal(path)) {
          add(path, 'expired', `expired (\`expires: ${stamp}\`): propose deleting it`)
        }
        continue
      }
    }
    if (fm.unclosed) {
      add(path, 'frontmatter', 'the frontmatter has no closing `---`, so none of it is read')
    } else if (fm.block === null) {
      add(path, 'frontmatter', 'no frontmatter: add `type` and `description`')
    } else {
      for (const key of ['type', 'description']) {
        if (value(fm.block, key) === null) add(path, 'frontmatter', `no \`${key}\`: add one`)
      }
      const effect = isLocal(path) ? '' : ' and hides every key from the index'
      for (const key of ['type', 'description', 'title']) {
        if (breaksYaml(rawValue(fm.block, key))) {
          add(
            path,
            'frontmatter',
            `\`${key}\` contains ": " unquoted, which is invalid YAML${effect}: quote the value`,
          )
        }
      }
    }

    for (const target of new Set(linkTargets(text))) {
      if (!exists(target)) {
        if (target.startsWith(`${MEMORY_DIR}/`)) {
          add(
            path,
            'broken-link',
            `links to \`${target}\`, which does not exist: fix or drop the link`,
          )
        } else {
          add(
            path,
            'stale',
            `refers to \`${target}\`, which is not in the vault: check the fact still holds`,
          )
        }
      } else if (!isLocal(path) && isLocal(target)) {
        add(
          path,
          'broken-link',
          `links to the personal \`${target}\`, which no other clone has: link a shared memory or drop it`,
        )
      }
    }

    if (!fm.unclosed) {
      group(byDescription, normalize(value(fm.block, 'description') ?? ''), path)
      group(byTitle, normalize(titleOf(fm.block, fm.body, path)), path)
    }
  }

  const reported = new Set()
  for (const [map, what] of [
    [byDescription, 'description'],
    [byTitle, 'title'],
  ]) {
    for (const paths of map.values()) {
      if (paths.length < 2) continue
      const key = paths.join('\n')
      if (reported.has(key)) continue
      reported.add(key)
      const others = paths
        .slice(1)
        .map((p) => `\`${p}\``)
        .join(', ')
      add(paths[0], 'duplicate', `same ${what} as ${others}: likely one fact, propose merging them`)
    }
  }

  return findings.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

export function lintVault(root) {
  return lintMemory(readMemoryFiles(root), (path) => existsSync(join(root, path)))
}

export function formatFindings(findings) {
  if (findings.length === 0) return 'No memory lint findings.\n'
  const lines = findings.map((f) => `- ${f.path} (${f.kind}): ${f.message}`)
  return [
    `${findings.length} memory lint finding(s). Proposals, not errors: fix a memory you or the user wrote; for shared memory someone else recorded, propose the change and let the user decide.`,
    '',
    ...lines,
    '',
  ].join('\n')
}

function runDirectly() {
  try {
    return realpathSync(process.argv[1] ?? '') === fileURLToPath(import.meta.url)
  } catch {
    return false
  }
}

if (runDirectly()) {
  const root = process.env.CLAUDE_PROJECT_DIR || process.cwd()
  process.stdout.write(formatFindings(lintVault(root)))
}
