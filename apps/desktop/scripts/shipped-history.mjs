import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const desktop = fileURLToPath(new URL('..', import.meta.url))
const src = join(desktop, 'src')
const out = join(src, 'main/vault/seed/shipped-history.json')

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

function vaultPath(path) {
  const seeded = /(?:^|\/)vault\/(?:shipped|once)\/(.+)$/.exec(path)
  if (seeded) return seeded[1]
  const agent = /^apps\/desktop\/src\/main\/agent\/(hooks|skills)\/(.+)$/.exec(path)
  return agent ? `.claude/${agent[1]}/${agent[2]}` : null
}

function current() {
  const files = new Map()
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.name !== '.DS_Store') {
        const match = /(?:^|\/)vault\/shipped\/(.+)$/.exec(relative(src, path).split(sep).join('/'))
        if (match) files.set(match[1], path)
      }
    }
  }
  walk(src)
  return files
}

const git = (args, input) => execFileSync('git', args, { cwd: desktop, input, maxBuffer: 1 << 30 })

function blobsInHistory(rels) {
  const raw = git([
    '-c',
    'core.quotePath=false',
    'log',
    '-m',
    '--reverse',
    '--no-renames',
    '--raw',
    '--no-abbrev',
    '--format=',
    'HEAD',
    '--',
    ':/apps/desktop/src',
  ]).toString('utf8')
  const blobs = new Map()
  for (const line of raw.split('\n')) {
    const match = /^:\d+ \d+ [0-9a-f]+ ([0-9a-f]+) \w+\t(.+)$/.exec(line)
    if (!match || /^0+$/.test(match[1])) continue
    const rel = vaultPath(match[2])
    if (rel === null || !rels.has(rel)) continue
    const list = blobs.get(rel) ?? []
    if (!list.includes(match[1])) list.push(match[1])
    blobs.set(rel, list)
  }
  return blobs
}

function hashBlobs(ids) {
  const hashes = new Map()
  if (ids.length === 0) return hashes
  const batch = git(['cat-file', '--batch'], ids.join('\n') + '\n')
  let at = 0
  while (at < batch.length) {
    const eol = batch.indexOf(0x0a, at)
    const [id, , size] = batch.subarray(at, eol).toString('utf8').split(' ')
    const start = eol + 1
    hashes.set(id, sha256(batch.subarray(start, start + Number(size))))
    at = start + Number(size) + 1
  }
  return hashes
}

const history = JSON.parse(readFileSync(out, 'utf8'))
const add = (rel, sha) => {
  const list = (history[rel] ??= [])
  if (!list.includes(sha)) list.push(sha)
}

const files = current()
if (process.argv.includes('--from-git')) {
  const blobs = blobsInHistory(new Set(files.keys()))
  const hashes = hashBlobs([...new Set([...blobs.values()].flat())])
  for (const [rel, ids] of blobs) for (const id of ids) add(rel, hashes.get(id))
}
for (const [rel, path] of files) {
  const text = readFileSync(path, 'utf8')
  const versions = (history[rel] ??= [])
  if (versions.includes(sha256(text))) continue
  const stamped = text.replace(
    /^\/\/ holi-revision: \d+$/m,
    `// holi-revision: ${versions.length + 1}`,
  )
  if (stamped !== text) writeFileSync(path, stamped)
  add(rel, sha256(stamped))
}

const sorted = Object.fromEntries(
  Object.keys(history)
    .sort()
    .map((rel) => [rel, history[rel]]),
)
writeFileSync(out, JSON.stringify(sorted, null, 2) + '\n')
console.log(`${out}: ${Object.values(sorted).flat().length} versions of ${files.size} files`)
