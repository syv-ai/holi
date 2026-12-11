#!/usr/bin/env node

import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'

const edge = process.argv[2]
const jobDir = process.env.CLAUDE_JOB_DIR
const ROUTES = { session: '/session', start: '/turn/start', end: '/turn/end' }

const TREES_DIR = '.holi/state/turn-trees'
const TREES_KEPT = 100
const SETTLE_WAIT_MS = 5000
const OBJECT_ID = /^[0-9a-f]{7,64}$/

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

function pendingOf(input) {
  if (input === null || typeof input !== 'object') return null
  const tasks = input.background_tasks
  const crons = input.session_crons
  if (!Array.isArray(tasks) && !Array.isArray(crons)) return null
  return (Array.isArray(tasks) ? tasks.length : 0) + (Array.isArray(crons) ? crons.length : 0)
}

const JOBS_FILE = '.holi/state/jobs.local.json'
const JOBS_KEPT = 100

function noteJob(root, input) {
  const conversation = input?.session_id
  if (typeof conversation !== 'string' || !/^[\w-]{1,128}$/.test(conversation)) return
  const file = join(root, JOBS_FILE)
  let jobs = []
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    const plain = (j) => typeof j?.job === 'string' && !/\p{C}/u.test(j.job)
    if (Array.isArray(parsed)) jobs = parsed.filter(plain)
  } catch {
  }
  const previous = jobs.find((j) => j.conversation === conversation)?.job
  if (input.source === 'resume' && previous !== undefined && previous !== jobDir) {
    process.stdout.write(
      existsSync(previous)
        ? `This conversation was resumed in a new job folder: $CLAUDE_JOB_DIR is now ${jobDir}. Files from before the resume are still in ${previous}.`
        : `This conversation was resumed in a new job folder: $CLAUDE_JOB_DIR is now ${jobDir}. The one before it is gone.`,
    )
  }
  const next = [{ conversation, job: jobDir }, ...jobs.filter((j) => j.conversation !== conversation)]
  mkdirSync(dirname(file), { recursive: true })
  const scratch = `${file}.${process.pid}`
  writeFileSync(scratch, `${JSON.stringify(next.slice(0, JOBS_KEPT), null, 2)}\n`)
  renameSync(scratch, file)
}

function git(root, args, env) {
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

function heldBack(root) {
  try {
    const paths = JSON.parse(
      readFileSync(join(root, '.holi/state/held-back.local.json'), 'utf8'),
    )?.paths
    return Array.isArray(paths) ? paths.filter((p) => typeof p === 'string' && p !== '') : []
  } catch {
    return []
  }
}

function worktreeTree(root) {
  const dir = mkdtempSync(join(tmpdir(), 'holi-stop-'))
  try {
    const index = join(dir, 'index')
    const real = git(root, ['rev-parse', '--path-format=absolute', '--git-path', 'index'])?.trim()
    if (!real) return null
    try {
      copyFileSync(real, index)
      const { atimeMs, mtimeNs } = statSync(real, { bigint: true })
      utimesSync(index, Number(atimeMs) / 1000, Number(mtimeNs / 1_000_000n) / 1000)
    } catch {
    }
    const env = { GIT_INDEX_FILE: index }
    const skip = heldBack(root).map((path) => `:(exclude,literal)${path}`)
    if (git(root, ['add', '--all', '--', '.', ...skip], env) === null) return null
    return git(root, ['write-tree'], env)?.trim() || null
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function saveTree(root, id, tree) {
  const dir = join(root, TREES_DIR)
  const file = join(dir, `${id}.local.json`)
  const temp = `${file}.${process.pid}.tmp`
  try {
    mkdirSync(dir, { recursive: true })
    writeFileSync(temp, `${JSON.stringify(tree ? { tree } : {})}\n`)
    renameSync(temp, file)
    const saved = readdirSync(dir)
      .filter((name) => name.endsWith('.local.json'))
      .map((name) => ({ name, at: statSync(join(dir, name)).mtimeMs }))
      .sort((x, y) => y.at - x.at)
    for (const old of saved.slice(TREES_KEPT)) rmSync(join(dir, old.name), { force: true })
  } catch {
    rmSync(temp, { force: true })
  }
}

function vaultRoot() {
  for (let dir = process.cwd(); ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.holi/vault'))) return dir
    if (dirname(dir) === dir) return null
  }
}

function bridge(root) {
  const env = Object.create(null)
  try {
    const text = readFileSync(join(root, '.holi/state/bridge.local.env'), 'utf8')
    for (const line of text.split('\n')) {
      const at = line.indexOf('=')
      if (at > 0) env[line.slice(0, at)] = line.slice(at + 1).trim()
    }
  } catch {
    return null
  }
  const { HOLI_BRIDGE_PORT: port, HOLI_BRIDGE_TOKEN: token } = env
  if (!/^\d+$/.test(port ?? '') || !/^[0-9a-f]+$/.test(token ?? '')) return null
  return { port, token }
}

async function signal(root, input) {
  const holi = bridge(root)
  if (holi === null) return null
  const query = new URLSearchParams({ t: holi.token, job: basename(jobDir) })
  if (edge === 'start') {
    query.set('pid', /^[1-9]\d*$/.test(process.env.CLAUDE_PID ?? '') ? process.env.CLAUDE_PID : String(process.ppid))
  }
  const pending = edge === 'end' ? pendingOf(input) : null
  if (pending !== null) query.set('pending', String(pending))
  const { CLAUDE_CODE_MESSAGING_SOCKET: socket, CLAUDE_CODE_MESSAGING_TOKEN: inboxToken } =
    process.env
  const body =
    edge !== 'end' && socket && inboxToken
      ? JSON.stringify({ socket, token: inboxToken })
      : undefined
  if (edge === 'session' && body === undefined) return null
  const res = await fetch(`http://127.0.0.1:${holi.port}${ROUTES[edge]}?${query}`, {
    method: 'POST',
    ...(body === undefined ? {} : { body, headers: { 'content-type': 'application/json' } }),
    signal: AbortSignal.timeout(edge === 'end' ? SETTLE_WAIT_MS : 2000),
  })
  if (edge !== 'end' || res.status !== 200) return null
  const tree = (await res.json())?.tree
  return typeof tree === 'string' && OBJECT_ID.test(tree) ? tree : null
}

async function main() {
  if (!Object.hasOwn(ROUTES, edge ?? '') || !jobDir) return
  const root = vaultRoot()
  if (root === null) return
  if (edge !== 'end') {
    if (edge === 'session') {
      try {
        noteJob(root, await hookInput())
      } catch {
      }
    }
    await signal(root, null)
    return
  }
  const input = await hookInput()
  const id = input?.session_id
  const conversation = typeof id === 'string' && /^[\w-]{1,128}$/.test(id) ? id : null
  const own = conversation === null ? null : worktreeTree(root)
  const settled = await signal(root, input).catch(() => null)
  if (conversation !== null) saveTree(root, conversation, settled ?? own)
}

main()
  .catch(() => {})
  .finally(() => process.exit(0))
