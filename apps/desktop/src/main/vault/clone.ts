import { mkdir, readdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { cloneRepo, openRepo, remoteUrl, runGit, type GitDeps, type GitRepo } from '../git'
import { isRemote } from '@holi/shared'
import { clonePathFor } from './registry'

export type CloneOutcome = { kind: 'cloned' } | { kind: 'adopted' }

/** @public */
export class ClonePathInUse extends Error {
  constructor(
    readonly path: string,
    readonly foundRemote: string | null,
  ) {
    super(
      foundRemote === null
        ? `${path} already exists and is not a Holi clone.`
        : `${path} is a clone of ${foundRemote}.`,
    )
    this.name = 'ClonePathInUse'
  }
}

function githubRemoteOf(url: string): string | null {
  const match =
    /^https:\/\/github\.com\/([^/]+)\/(.+?)(?:\.git)?$/.exec(url) ??
    /^git@github\.com:([^/]+)\/(.+?)(?:\.git)?$/.exec(url)
  return match ? `${match[1]}/${match[2]}` : null
}

async function isEmptyOrAbsent(path: string): Promise<boolean> {
  const entries = await readdir(path).catch(() => null)
  return entries === null || entries.length === 0
}

export async function ensureClone(args: {
  root: string
  remote: string
  url?: string
  deps?: GitDeps
}): Promise<{ repo: GitRepo; outcome: CloneOutcome }> {
  if (!isRemote(args.remote)) throw new Error(`not an owner/repo remote: ${args.remote}`)
  const dest = clonePathFor(args.root, args.remote)

  if (await isEmptyOrAbsent(dest)) {
    await mkdir(dirname(dest), { recursive: true })
    const repo = await cloneRepo({ url: args.url ?? remoteUrl(args.remote), dest }, args.deps)
    return { repo, outcome: { kind: 'cloned' } }
  }

  const origin = await runGit(dest, ['remote', 'get-url', 'origin'], args.deps).catch(() => null)
  if (origin === null || origin === '') throw new ClonePathInUse(dest, null)

  const found = githubRemoteOf(origin)
  if (found !== null && found.toLowerCase() !== args.remote.toLowerCase()) {
    throw new ClonePathInUse(dest, found)
  }

  return { repo: openRepo(dest, args.deps), outcome: { kind: 'adopted' } }
}
