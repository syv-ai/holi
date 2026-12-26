import { execFile } from 'node:child_process'
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll } from 'vitest'

const exec = promisify(execFile)

const dirs: string[] = []
let remoteTemplate: Promise<string> | undefined
let remoteTemplateDir: string | undefined

export async function cleanupFixtures(): Promise<void> {
  for (const d of dirs) await rm(d, { recursive: true, force: true }).catch(() => {})
  dirs.length = 0
}

afterAll(async () => {
  if (remoteTemplateDir) {
    await rm(remoteTemplateDir, { recursive: true, force: true }).catch(() => {})
  }
  remoteTemplateDir = undefined
  remoteTemplate = undefined
})

export async function tmp(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

const WHO = [
  '-c',
  'user.name=Holi Test',
  '-c',
  'user.email=test@holi.invalid',
  '-c',
  'commit.gpgsign=false',
  '-c',
  'tag.gpgSign=false',
]

export async function plainGit(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await exec('git', [...WHO, ...args], { cwd })
  return stdout.trim()
}

async function makeRemoteTemplate(): Promise<string> {
  const base = await mkdtemp(join(tmpdir(), 'holi-git-remote-template-'))
  remoteTemplateDir = base
  const bare = join(base, 'origin.git')
  await exec('git', ['init', '--bare', '-b', 'main', bare])

  const seed = join(base, 'seed')
  await exec('git', ['clone', bare, seed])
  await writeFile(join(seed, 'README.md'), '# Vault\n', 'utf8')
  await mkdir(join(seed, '.holi'), { recursive: true })
  await writeFile(join(seed, '.holi', 'vault'), '1\n', 'utf8')
  await plainGit(seed, ['add', '-A'])
  await plainGit(seed, ['commit', '-m', 'seed'])
  await plainGit(seed, ['push', 'origin', 'main'])
  return bare
}

export async function makeRemote(): Promise<string> {
  remoteTemplate ??= makeRemoteTemplate()
  const template = await remoteTemplate
  const base = await tmp('holi-git-remote-')
  const bare = join(base, 'origin.git')
  await cp(template, bare, { recursive: true })
  return bare
}

export async function makeEmptyRemote(): Promise<string> {
  const base = await tmp('holi-git-empty-')
  const bare = join(base, 'origin.git')
  await exec('git', ['init', '--bare', '-b', 'main', bare])
  return bare
}

export async function makeNonVaultRemote(): Promise<string> {
  const base = await tmp('holi-git-plain-')
  const bare = join(base, 'origin.git')
  await exec('git', ['init', '--bare', '-b', 'main', bare])

  const seed = join(base, 'seed')
  await exec('git', ['clone', bare, seed])
  await writeFile(join(seed, 'README.md'), '# Just code\n', 'utf8')
  await plainGit(seed, ['add', '-A'])
  await plainGit(seed, ['commit', '-m', 'seed'])
  await plainGit(seed, ['push', 'origin', 'main'])
  return bare
}

export async function makeClone(remote: string, name = 'clone'): Promise<string> {
  const base = await tmp(`holi-git-${name}-`)
  const dir = join(base, name)
  await exec('git', ['clone', remote, dir])
  await plainGit(dir, ['config', 'user.name', 'Holi Test'])
  await plainGit(dir, ['config', 'user.email', 'test@holi.invalid'])
  return dir
}

export async function commitFile(repo: string, rel: string, text: string): Promise<void> {
  await mkdir(join(repo, rel, '..'), { recursive: true })
  await writeFile(join(repo, rel), text, 'utf8')
  await plainGit(repo, ['add', '-A'])
  await plainGit(repo, ['commit', '-m', `write ${rel}`])
}

export const SUBCOMMAND_SH = `subcommand() {
  while [ $# -gt 0 ]; do
    case "$1" in
      -c|-C) shift 2 ;;
      -*) shift ;;
      *) printf '%s' "$1"; return ;;
    esac
  done
}
`
