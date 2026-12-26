import { createHash } from 'node:crypto'
import {
  access,
  chmod,
  constants,
  copyFile,
  link,
  lstat,
  mkdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { runGit } from '../git'

type LeftAlone =
  'combined' | 'edited' | 'elsewhere' | 'managed' | 'own-path' | 'switched-off' | 'unreadable'

export type GitHookInstall =
  { kind: 'installed'; runsFirst: string | null } | { kind: 'left-alone'; reason: LeftAlone }

type OwnHook = { kind: 'holi'; runsFirst: string | null } | { kind: 'none' }
type PersonHook = { kind: 'callable' } | { kind: 'inert' }
type FoundHook = OwnHook | PersonHook | { kind: 'left-alone'; reason: LeftAlone }

const MARK = '# Holi large-file guard (auto-generated'
const HOLI_START = `#!/bin/sh\n${MARK}`
const KEPT_NAME = 'before-holi-pre-commit'
const KEPT_NAME_IN_HOOK = /\/(before-holi-pre-commit(?:-\d+)?)"/
const NEXT_NAME = 'next-holi-pre-commit'
const CHECKSUM = /^# Checksum: ([0-9a-f]{64})\n/m
const OWN_PATH =
  /\$\{?0(?!\d)|BASH_SOURCE|ZSH_(?:ARGZERO|SCRIPT)|\(%\):-%|\bstatus (?:current-)?(?:filename|dirname|basename)|PROGRAM_NAME|FindBin|__(?:FILE|file|filename|dirname|DIR)__|__(?:filename|dirname)\b|import\.meta|\bargv0\b|\bargv\s*\[\s*[01]\s*\]|PSCommandPath|PSScriptRoot|MyInvocation/
const AWK_PROGRAM = /\bawk\b(?:[^'"\n$;|&]*\s'[^']*')+/g
const CD_ABOVE_GIT_DIR = /\bcd "?\$\(dirname "?\$(?:0|\{0\})"?\)"?\/\.\.\/\.\./g
const PUTS_ITSELF_BACK = /lefthook/i

const checksum = (text: string) => createHash('sha256').update(text).digest('hex')

function withChecksum(script: string): string {
  const afterMark = script.indexOf('\n', HOLI_START.length) + 1
  return `${script.slice(0, afterMark)}# Checksum: ${checksum(script)}\n${script.slice(afterMark)}`
}

function editedSinceWritten(text: string): boolean {
  const line = CHECKSUM.exec(text)
  return line !== null && checksum(text.replace(line[0], '')) !== line[1]
}

function asksForItsOwnPath(text: string): boolean {
  return OWN_PATH.test(text.replace(AWK_PROGRAM, '').replace(CD_ABOVE_GIT_DIR, ''))
}

function unlessMissing(error: NodeJS.ErrnoException): null {
  if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
  throw error
}

async function usesHooksDir(root: string, hooksDir: string): Promise<boolean> {
  const used = resolve(root, await runGit(root, ['rev-parse', '--git-path', 'hooks']))
  const here = await lstat(hooksDir).catch(unlessMissing)
  if (here === null) return used === hooksDir
  if (!here.isDirectory()) return false
  return (await realpath(used).catch(unlessMissing)) === (await realpath(hooksDir))
}

async function findHook(path: string, platform: NodeJS.Platform): Promise<FoundHook> {
  const unreadable = { kind: 'left-alone', reason: 'unreadable' } as const
  const entry = await lstat(path).catch(unlessMissing)
  if (entry === null) {
    if (platform !== 'win32') return { kind: 'none' }
    return (await lstat(`${path}.exe`).catch(unlessMissing)) === null
      ? { kind: 'none' }
      : unreadable
  }
  const runs =
    platform === 'win32' ||
    (await access(path, constants.X_OK).then(
      () => true,
      () => false,
    ))
  const bytes = await stat(path)
    .then((found) => (found.isFile() ? readFile(path) : null))
    .catch(() => null)
  if (bytes === null) {
    if (runs) return unreadable
    return { kind: entry.isSymbolicLink() ? 'callable' : 'inert' }
  }
  const text = bytes.toString('utf8')
  if (text.startsWith(HOLI_START)) {
    if (editedSinceWritten(text)) return { kind: 'left-alone', reason: 'edited' }
    const runsFirst = KEPT_NAME_IN_HOOK.exec(text)?.[1] ?? null
    if (!runs && runsFirst !== null) return { kind: 'left-alone', reason: 'switched-off' }
    return { kind: 'holi', runsFirst }
  }
  if (!runs) return { kind: 'inert' }
  if (bytes.includes(0) || (platform === 'win32' && !text.startsWith('#!'))) return unreadable
  if (text.includes(MARK) || text.includes(KEPT_NAME)) {
    return { kind: 'left-alone', reason: 'combined' }
  }
  if (PUTS_ITSELF_BACK.test(text)) return { kind: 'left-alone', reason: 'managed' }
  if (asksForItsOwnPath(text)) return { kind: 'left-alone', reason: 'own-path' }
  return { kind: 'callable' }
}

async function sameHook(a: string, b: string): Promise<boolean> {
  const [left, right] = await Promise.all([lstat(a), lstat(b)])
  if (left.mode !== right.mode) return false
  if (left.isSymbolicLink()) return (await readlink(a)) === (await readlink(b))
  return left.isFile() && (await readFile(a)).equals(await readFile(b))
}

async function keepBeside(hooksDir: string, hook: string): Promise<string> {
  for (let n = 1; ; n++) {
    const name = n === 1 ? KEPT_NAME : `${KEPT_NAME}-${n}`
    const kept = join(hooksDir, name)
    if ((await lstat(kept).catch(unlessMissing)) !== null) {
      if (await sameHook(hook, kept)) return name
      continue
    }
    if ((await lstat(hook)).isSymbolicLink()) await symlink(await readlink(hook), kept)
    else await link(hook, kept).catch(() => copyFile(hook, kept, constants.COPYFILE_EXCL))
    return name
  }
}

function runFirst(name: string): string {
  const path = `"\${0%/*}/${name}"`
  return `# The pre-commit hook that was here before Holi's is kept beside it and runs first.
if [ -x ${path} ]; then
  ${path} "$@" || exit $?
fi
`
}

export async function placeHook(
  root: string,
  platform: NodeJS.Platform,
  scriptFor: (runFirst: string) => string,
): Promise<GitHookInstall> {
  const hooksDir = join(root, '.git', 'hooks')
  if (!(await usesHooksDir(root, hooksDir))) return { kind: 'left-alone', reason: 'elsewhere' }
  await mkdir(hooksDir, { recursive: true })
  const hookPath = join(hooksDir, 'pre-commit')
  const found = await findHook(hookPath, platform)
  if (found.kind === 'left-alone') return found

  const kept =
    found.kind === 'callable' || found.kind === 'inert'
      ? await keepBeside(hooksDir, hookPath)
      : null
  const runsFirst =
    found.kind === 'holi' ? found.runsFirst : found.kind === 'callable' ? kept : null
  const next = join(hooksDir, NEXT_NAME)
  await rm(next, { force: true })
  await writeFile(next, withChecksum(scriptFor(runsFirst === null ? '' : runFirst(runsFirst))), {
    encoding: 'utf8',
    flag: 'wx',
  })
  await chmod(next, 0o755)
  await rename(next, hookPath)
  return { kind: 'installed', runsFirst }
}
