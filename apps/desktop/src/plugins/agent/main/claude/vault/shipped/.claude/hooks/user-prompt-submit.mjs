#!/usr/bin/env node

import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'

const root = process.env.CLAUDE_PROJECT_DIR || process.cwd()
const jobDir = process.env.CLAUDE_JOB_DIR

async function hookInput() {
  if (process.stdin.isTTY) return null
  const read = (async () => {
    let text = ''
    for await (const chunk of process.stdin) text += chunk
    return text
  })()
  const text = await Promise.race([read, new Promise((r) => setTimeout(() => r(null), 1000))])
  try {
    return text ? JSON.parse(text) : null
  } catch {
    return null
  }
}

const SHOWN = 10

function readJson(rel) {
  try {
    return JSON.parse(readFileSync(join(root, rel), 'utf8'))
  } catch {
    return null
  }
}

function git(args, env) {
  try {
    return execFileSync('git', ['--no-optional-locks', ...args], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 2000,
    })
  } catch {
    return null
  }
}

function worktreeTree(held) {
  const dir = mkdtempSync(join(tmpdir(), 'holi-prompt-'))
  try {
    const index = join(dir, 'index')
    const real = git(['rev-parse', '--path-format=absolute', '--git-path', 'index'])?.trim()
    if (!real) return null
    try {
      copyFileSync(real, index)
      const { atimeMs, mtimeNs } = statSync(real, { bigint: true })
      utimesSync(index, Number(atimeMs) / 1000, Number(mtimeNs / 1_000_000n) / 1000)
    } catch {
    }
    const env = { GIT_INDEX_FILE: index }
    const skip = held.map((path) => `:(exclude,literal)${path}`)
    if (git(['add', '--all', '--', '.', ...skip], env) === null) return null
    return git(['write-tree'], env)?.trim() || null
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const PATH_MAX = 200

const escaped = (text) =>
  text
    .split('')
    .map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`)
    .join('')

const shown = (path) => {
  const cut = path.length > PATH_MAX ? `${path.slice(0, PATH_MAX - 1)}…` : path
  if (!/[`\p{C}\p{Zl}\p{Zp}]/u.test(cut)) return `\`${cut}\``
  return JSON.stringify(cut).replace(/[\p{C}\p{Zl}\p{Zp}]/gu, escaped)
}

function focusLine() {
  const context = readJson('.holi/state/context.local.json')
  if (typeof context?.focusedPath !== 'string' || context.focusedPath === '') return null
  const { startLine, endLine } = context.selection ?? {}
  const selected = !Number.isInteger(startLine)
    ? ''
    : startLine === endLine
      ? `selected line ${startLine}; `
      : `selected lines ${startLine}-${endLine}; `
  return `Focused note: ${shown(context.focusedPath)} (${selected}use \`Read\` to view its contents)`
}

const SECRET_NAME = /^\.(env|secrets)(\..+)?$/i

const worthNaming = (path) =>
  !path.startsWith('.holi/state/') &&
  !path.includes('.local.') &&
  !path.split('/').some((segment) => SECRET_NAME.test(segment))

function heldBack() {
  const paths = readJson('.holi/state/held-back.local.json')?.paths
  return Array.isArray(paths) ? paths.filter((p) => typeof p === 'string' && p !== '') : []
}

const OBJECT_ID = /^[0-9a-f]{7,64}$/
const TREES_DIR = '.holi/state/turn-trees'

const validConversation = (id) => typeof id === 'string' && /^[\w-]{1,128}$/.test(id)

function markTaken(id) {
  const file = join(root, TREES_DIR, `${id}.local.json`)
  const temp = `${file}.${process.pid}.tmp`
  try {
    mkdirSync(join(root, TREES_DIR), { recursive: true })
    writeFileSync(temp, '{}\n')
    renameSync(temp, file)
    return true
  } catch {
    try {
      rmSync(temp, { force: true })
    } catch {
    }
    return false
  }
}

function takeTree(id) {
  if (!validConversation(id)) return undefined
  const file = join(root, TREES_DIR, `${id}.local.json`)
  if (!existsSync(file)) return undefined
  const tree = readJson(join(TREES_DIR, `${id}.local.json`))?.tree
  if (typeof tree !== 'string' || !OBJECT_ID.test(tree)) return null
  return markTaken(id) ? tree : null
}

function lastEnd(input) {
  const taken = takeTree(input?.session_id)
  if (taken !== undefined) return taken
  const turns = readJson('.holi/state/turns.local.json')
  const job = basename(jobDir)
  const end = Array.isArray(turns) ? turns.find((t) => t?.sessionId === job)?.end : undefined
  if (typeof end !== 'string' || !OBJECT_ID.test(end)) return null
  return !validConversation(input?.session_id) || markTaken(input.session_id) ? end : null
}

function changesLine(input) {
  if (!jobDir) return null
  const end = lastEnd(input)
  if (end === null) return null

  const held = heldBack()
  const now = worktreeTree(held)
  if (now === null) return null
  const changed = git(['diff-tree', '-r', '--name-only', '--no-renames', '-z', end, now, '--'])
  if (changed === null) return null
  const paths = changed
    .split('\0')
    .filter(Boolean)
    .filter(worthNaming)
    .filter((path) => !held.includes(path))
  if (paths.length === 0) return null

  const named = paths.slice(0, SHOWN).map(shown)
  const more = paths.length > SHOWN ? ` and ${paths.length - SHOWN} more` : ''
  return `Changed since your last turn, not by you: ${named.join(', ')}${more} (\`git diff ${end.slice(0, 12)}\` shows how)`
}

const input = await hookInput()
const lines = [focusLine(), changesLine(input)].filter(Boolean)
if (lines.length > 0) process.stdout.write(lines.join('\n'))
process.exit(0)
