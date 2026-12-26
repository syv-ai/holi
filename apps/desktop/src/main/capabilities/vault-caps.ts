import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, readFile, writeFile, unlink, mkdir, open, readdir, rename } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  isAppBundlePath,
  syncLabel,
  type RecentEntry,
  type SyncState,
  type VaultRelPath,
  type VaultSnapshot,
} from '@holi/shared'
import { exactPath } from '@holi/shared/path-safety-node'
import { tryGit } from '../git'
import { describeLinked } from '../vault/seed/update'
import { isMarkdownNotePath, isOrdinaryNotePath } from '../vault/vault-store'
import { writeScreenshot } from '../screenshot-files'
import { readVaultSettings } from '../vault/settings'
import { withFileLock, writeAtomic } from '../vault/vault-files'
import { isSearchable, searchVault, type SearchHit } from '../vault/search'
import { CapabilityError, unavailable } from './error'
import {
  inSnapshot,
  readableOrNull,
  readablePath,
  readNote,
  requireOpen,
  shownPath,
  writableFile,
  writablePath,
} from './fences'
import { flagParam, limitParam, noParams, paramsObject, pathParams, stringParam } from './params'
import { cap, type CapabilityContext } from './registry'
import { renderNote } from './render-note'

const APP_RECENT_KINDS: ReadonlySet<RecentEntry['kind']> = new Set(['path', 'surface'])

function syncText(state: SyncState | null): string {
  if (state === null) return 'not open'
  const text = syncLabel(state).text
  return state.kind === 'conflict' || state.kind === 'reconciling'
    ? [text, ...state.paths].join('\n')
    : text
}

export const VAULT_NAMESPACES = ['docs', 'vault', 'sync', 'skills'] as const

export interface SkillsUpdated {
  summary: string
  changed: string[]
  conflicts: { prompt: string; summary: string } | null
}

export interface SkillsStatus {
  pending: string[]
  linked: string[]
  release: string | null
  autoUpdate: boolean
}

export interface VaultCapabilitiesDeps {
  updateSkills(remote: string): Promise<SkillsUpdated>
  skillsStatus(remote: string): Promise<SkillsStatus>
  open(remote: string, path: VaultRelPath): void | Promise<void>
  screenshot(remote: string, path: VaultRelPath): Promise<Uint8Array>
}

async function shownFile(ctx: CapabilityContext, path: string): Promise<VaultRelPath> {
  const rel = shownPath(path.replace(/\/+$/, ''))
  if (isAppBundlePath(rel) && (await ctx.snapshot()).dirs.includes(rel)) return rel
  return inSnapshot(ctx, rel, path)
}

const revision = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')

async function writePath(ctx: CapabilityContext, path: string): Promise<string> {
  const rel = readablePath(path)
  if (!isOrdinaryNotePath(rel, await ctx.claims())) {
    throw new CapabilityError('FORBIDDEN', path)
  }
  return rel
}

function writeParams(raw: unknown, withRevision: boolean, withBody: boolean) {
  const p = paramsObject(raw)
  const path = stringParam(p, 'path')
  const body = withBody
    ? typeof p.body === 'string'
      ? p.body
      : (() => {
          throw new CapabilityError('BAD_REQUEST', 'body is required')
        })()
    : undefined
  const expected = withRevision ? stringParam(p, 'revision') : undefined
  if (expected !== undefined && !/^[a-f0-9]{64}$/.test(expected)) {
    throw new CapabilityError('BAD_REQUEST', 'revision must be a SHA256 hex digest')
  }
  return { path, body, revision: expected }
}

const MAX_NOTE_BYTES = 1024 * 1024

async function readFromStart(handle: Awaited<ReturnType<typeof open>>): Promise<Buffer> {
  const stat = await handle.stat()
  const bytes = Buffer.alloc(stat.size)
  let offset = 0
  while (offset < bytes.length) {
    const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset)
    if (bytesRead === 0) break
    offset += bytesRead
  }
  return bytes.subarray(0, offset)
}

function pushedReceipt(result: unknown): boolean {
  return (
    typeof result === 'object' && result !== null && 'pushed' in result && result.pushed === true
  )
}

function receipt(
  path: string,
  revision: string | null,
  settlement: Awaited<ReturnType<CapabilityContext['core']['settle']>>,
) {
  return { path, revision, ...settlement }
}

async function writableAbs(ctx: Parameters<typeof readNote>[0], rel: string): Promise<string> {
  const abs = await exactPath(ctx.root, rel)
  if (abs === null) throw new CapabilityError('FORBIDDEN', rel)
  let parent = ctx.root
  for (const part of rel.split('/')) {
    const entries = await readdir(parent).catch(() => [])
    const alias = entries.find(
      (entry) => entry.toLowerCase() === part.toLowerCase() && entry !== part,
    )
    if (alias !== undefined) throw new CapabilityError('FORBIDDEN', rel)
    parent = join(parent, part)
  }
  const ignored = await tryGit(ctx.root, ['check-ignore', '-q', '--', rel]).catch(() => null)
  if (ignored === null || (ignored.code !== 0 && ignored.code !== 1)) {
    throw new CapabilityError('UNAVAILABLE', 'Could not verify git ignore status')
  }
  if (ignored.code === 0) throw new CapabilityError('FORBIDDEN', rel)
  return abs
}

export const vaultCapabilities = (deps: VaultCapabilitiesDeps) => ({
  'docs.list': cap({
    doors: ['app', 'cli'],
    cli: { args: [], summary: 'every note an app may read, one path per line' },
    params: noParams,
    run: async (ctx): Promise<VaultSnapshot['docs']> =>
      (await ctx.snapshot()).docs.filter((d) => readableOrNull(d.path) !== null),
    text: (docs) => docs.map((d) => d.path).join('\n'),
  }),

  'docs.read': cap({
    doors: ['app', 'cli'],
    cli: { args: ['path'], summary: "a note's text, as an app reads it" },
    params: pathParams,
    run: (ctx, { path }): Promise<string> => readNote(ctx, path),
    text: (body) => body,
  }),

  'docs.create': cap({
    doors: ['cli'],
    cli: { args: ['path'], summary: 'create an ordinary Markdown note from stdin', stdin: 'body' },
    writes: true,
    cliSucceeded: pushedReceipt,
    params: (raw) => writeParams(raw, false, true),
    run: async (ctx, { path, body }) => {
      requireOpen(ctx)
      const rel = await writePath(ctx, path)
      const abs = await writableAbs(ctx, rel)
      const bytes = Buffer.from(body!, 'utf8')
      if (bytes.length > MAX_NOTE_BYTES)
        throw new CapabilityError('BAD_REQUEST', 'Note is too large')
      await mkdir(dirname(abs), { recursive: true })
      if ((await exactPath(ctx.root, rel)) !== abs) throw new CapabilityError('FORBIDDEN', path)
      await writeFile(abs, bytes, { flag: 'wx' }).catch((err: NodeJS.ErrnoException) => {
        if (err.code === 'EEXIST') throw new CapabilityError('CONFLICT', path)
        throw err
      })
      const expected = revision(bytes)
      return receipt(rel, expected, await ctx.core.settle(rel, expected))
    },
  }),

  'docs.update': cap({
    doors: ['cli'],
    cli: {
      args: ['path', 'revision'],
      summary: 'replace a note when its SHA256 revision matches',
      stdin: 'body',
    },
    writes: true,
    cliSucceeded: pushedReceipt,
    params: (raw) => writeParams(raw, true, true),
    run: async (ctx, { path, body, revision: expected }) => {
      requireOpen(ctx)
      const rel = await writePath(ctx, path)
      const abs = await writableAbs(ctx, rel)
      const bytes = Buffer.from(body!, 'utf8')
      if (bytes.length > MAX_NOTE_BYTES)
        throw new CapabilityError('BAD_REQUEST', 'Note is too large')
      await withFileLock(abs, async () => {
        const temporary = `${abs}.holi-${process.pid}-${Date.now()}.local.tmp`
        const checkCurrent = async () => {
          if ((await exactPath(ctx.root, rel)) !== abs) {
            throw new CapabilityError('CONFLICT', 'Stale revision')
          }
          const handle = await open(abs, constants.O_RDONLY | constants.O_NOFOLLOW)
          try {
            if (revision(await readFromStart(handle)) !== expected) {
              throw new CapabilityError('CONFLICT', 'Stale revision')
            }
          } finally {
            await handle.close()
          }
        }
        try {
          await checkCurrent()
          const tempHandle = await open(
            temporary,
            constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY,
            0o600,
          )
          try {
            await tempHandle.writeFile(bytes)
            await tempHandle.sync()
          } finally {
            await tempHandle.close()
          }
          await checkCurrent()
          await rename(temporary, abs)
        } finally {
          await unlink(temporary).catch(() => {})
        }
      })
      const expectedRevision = revision(bytes)
      return receipt(rel, expectedRevision, await ctx.core.settle(rel, expectedRevision))
    },
  }),

  'docs.delete': cap({
    doors: ['cli'],
    cli: { args: ['path', 'revision'], summary: 'delete a note when its SHA256 revision matches' },
    writes: true,
    cliSucceeded: pushedReceipt,
    params: (raw) => writeParams(raw, true, false),
    run: async (ctx, { path, revision: expected }) => {
      requireOpen(ctx)
      const rel = await writePath(ctx, path)
      const abs = await writableAbs(ctx, rel)
      await withFileLock(abs, async () => {
        if ((await exactPath(ctx.root, rel)) !== abs) {
          throw new CapabilityError('CONFLICT', 'Stale revision')
        }
        const handle = await open(abs, constants.O_RDONLY | constants.O_NOFOLLOW)
        try {
          if (revision(await readFromStart(handle)) !== expected) {
            throw new CapabilityError('CONFLICT', 'Stale revision')
          }
        } finally {
          await handle.close()
        }
        if ((await exactPath(ctx.root, rel)) !== abs) {
          throw new CapabilityError('CONFLICT', 'Stale revision')
        }
        await unlink(abs)
      })
      return receipt(rel, null, await ctx.core.settle(rel, null))
    },
  }),

  'docs.settle': cap({
    doors: ['cli'],
    cli: {
      args: ['path'],
      flags: ['absent'],
      summary: 'retry commit and push for the current note revision',
    },
    writes: true,
    cliSucceeded: pushedReceipt,
    params: (raw) => {
      const p = paramsObject(raw)
      const path = stringParam(p, 'path')
      const absent = flagParam(p, 'absent')
      const expected = absent ? null : stringParam(p, 'revision')
      if (expected !== null && !/^[a-f0-9]{64}$/.test(expected)) {
        throw new CapabilityError('BAD_REQUEST', 'revision must be a SHA256 hex digest')
      }
      return { path, expected }
    },
    run: async (ctx, { path, expected }) => {
      requireOpen(ctx)
      const rel = await writePath(ctx, path)
      const abs = await writableAbs(ctx, rel)
      if (expected === null) {
        if (
          await lstat(abs).then(
            () => true,
            () => false,
          )
        ) {
          throw new CapabilityError('CONFLICT', 'Expected path to be absent')
        }
      } else {
        const bytes = await readFile(abs).catch(() => null)
        if (bytes === null || revision(bytes) !== expected) {
          throw new CapabilityError('CONFLICT', 'Current revision does not match')
        }
      }
      return receipt(rel, expected, await ctx.core.settle(rel, expected))
    },
  }),

  'docs.inspect': cap({
    doors: ['cli'],
    cli: { args: ['path'], summary: "a note's body and SHA256 revision from the same read" },
    params: pathParams,
    run: async (ctx, { path }): Promise<{ body: string; revision: string }> => {
      const rel = await writePath(ctx, path)
      const abs = await writableAbs(ctx, rel)
      const handle = await open(abs, constants.O_RDONLY | constants.O_NOFOLLOW)
      let bytes: Buffer
      try {
        bytes = await readFromStart(handle)
      } finally {
        await handle.close()
      }
      return { body: bytes.toString('utf8'), revision: revision(bytes) }
    },
  }),

  'docs.render': cap({
    doors: ['app', 'cli'],
    cli: { args: ['path'], summary: 'a note as the HTML a vault app shows' },
    params: pathParams,
    run: async (ctx, { path }): Promise<string> => renderNote(await readNote(ctx, path)),
    text: (html) => html,
  }),

  'docs.open': cap({
    doors: ['cli'],
    cli: { args: ['path'], summary: 'show a note, task or other vault file in a tab' },
    params: pathParams,
    run: async (ctx, { path }) => {
      requireOpen(ctx)
      const rel = await shownFile(ctx, path)
      await deps.open(ctx.remote, rel)
      return { path: rel }
    },
    text: ({ path }) => `opened ${path}`,
  }),

  'docs.screenshot': cap({
    doors: ['cli'],
    cli: {
      args: ['path'],
      summary: "a PNG of a file's tab as the user sees it (opens it); prints the PNG's path",
    },
    params: pathParams,
    run: async (ctx, { path }) => {
      requireOpen(ctx)
      const rel = await shownFile(ctx, path)
      const png = await deps.screenshot(ctx.remote, rel)
      return { path: rel, png: await writeScreenshot(png) }
    },
    text: ({ png }) => png,
  }),

  'docs.write': cap({
    doors: ['app'],
    writes: true,
    params: (raw) => {
      const p = paramsObject(raw)
      const { text, base } = p
      if (typeof text !== 'string') throw new CapabilityError('BAD_REQUEST', 'text must be text')
      if (base !== null && typeof base !== 'string') {
        throw new CapabilityError(
          'BAD_REQUEST',
          'base is required: the text you read, or null for a new note',
        )
      }
      return { path: stringParam(p, 'path'), text, base }
    },
    run: async (ctx, { path, text, base }): Promise<{ path: string }> => {
      requireOpen(ctx)
      const rel = writablePath(path)
      if (!isMarkdownNotePath(rel)) {
        throw new CapabilityError('BAD_REQUEST', `only a note (.md) can be written: ${rel}`)
      }
      const abs = await writableFile(ctx, rel)
      await withFileLock(abs, async () => {
        const current = await readFile(abs, 'utf8').catch(() => null)
        if (current !== base) {
          throw new CapabilityError(
            'CONFLICT',
            base === null
              ? `already exists: ${rel}`
              : current === null
                ? `no longer exists: ${rel}`
                : `changed since it was read: ${rel}`,
          )
        }
        const claim = (await ctx.claims()).find((c) => c.match(rel))
        try {
          claim?.checkNoteWrite?.(rel, current, text)
        } catch (err) {
          throw new CapabilityError('BAD_REQUEST', (err as Error).message)
        }
        await writeAtomic(ctx.root, rel, text, ctx.assertCurrent)
      })
      return { path: rel }
    },
  }),

  'docs.search': cap({
    doors: ['app'],
    params: (raw) => {
      const q = stringParam(paramsObject(raw), 'q').trim()
      if (q === '' || q.length > 200) {
        throw new CapabilityError('BAD_REQUEST', 'q must be 1 to 200 characters')
      }
      return { q }
    },
    run: async (ctx, { q }): Promise<SearchHit[]> =>
      searchVault(ctx.root, (await ctx.snapshot()).docs, q, isSearchable),
    text: (hits) => hits.map((h) => `${h.path}\t${h.snippet ?? ''}`).join('\n'),
  }),

  'vault.recents': cap({
    doors: ['app', 'cli'],
    cli: { args: [], summary: 'what the user opened recently, newest first' },
    params: noParams,
    run: async (ctx): Promise<RecentEntry[]> =>
      ctx.core
        .recents()
        .filter((e) => APP_RECENT_KINDS.has(e.kind))
        .filter((e) => (e.kind === 'path' ? readableOrNull(e.key) : true))
        .filter((e) => e.id === undefined || readableOrNull(e.id) !== null),
    text: (entries) =>
      entries
        .map((e) => [e.kind, e.key, ...(e.id === undefined ? [] : [e.id])].join('\t'))
        .join('\n'),
  }),

  'vault.settings': cap({
    doors: ['app'],
    params: noParams,
    run: async (ctx) => {
      const {
        warnings: _warnings,
        localFault: _localFault,
        defaultAgentFault: _defaultAgentFault,
        ...settings
      } = await readVaultSettings(ctx.root)
      return settings
    },
  }),

  'vault.members': cap({
    doors: ['app', 'cli'],
    cli: { args: [], summary: 'the people who can reach this vault on GitHub' },
    params: noParams,
    run: (ctx) =>
      unavailable(async () =>
        (await ctx.core.members()).map((m) => ({
          login: m.login,
          ...(m.avatarUrl !== undefined ? { avatarUrl: m.avatarUrl } : {}),
        })),
      ),
    text: (members) => members.map((m) => m.login).join('\n'),
  }),

  'vault.history': cap({
    doors: ['app'],
    params: (raw) => {
      const p = paramsObject(raw)
      const path = p.path === undefined || p.path === '' ? undefined : stringParam(p, 'path')
      return { path, limit: limitParam(p, 'limit', 50, 200) }
    },
    run: async (ctx, { path, limit }) => {
      const repo = ctx.core.repo()
      if (path !== undefined) {
        const rel = readablePath(path)
        return (await repo.log({ path: rel, limit })).map(({ sha, subject, date, author }) => ({
          sha,
          subject,
          date,
          author,
        }))
      }
      const [commits, touched] = await Promise.all([repo.log({ limit }), repo.commitFiles(limit)])
      const filesBySha = new Map(touched.map((t) => [t.sha, t.files]))
      return commits.flatMap(({ sha, subject, date, author }) => {
        const all = filesBySha.get(sha)
        if (all === undefined) return []
        const files = all.filter((f) => readableOrNull(f) !== null)
        if (all.length > 0 && files.length === 0) return []
        return [{ sha, subject, date, author, files }]
      })
    },
    text: (commits) => commits.map((c) => `${c.date}\t${c.author}\t${c.subject}`).join('\n'),
  }),

  'sync.status': cap({
    doors: ['app', 'cli'],
    cli: { args: [], summary: "the vault's sync state, as the nav shows it" },
    params: noParams,
    run: async (ctx): Promise<SyncState | null> => {
      const state = ctx.core.syncState()
      if (ctx.bundle === null || state === null) return state
      if (state.kind === 'paused' && state.commitFailing)
        return { ...state, reason: 'cannot commit' }
      if (state.kind !== 'conflict' && state.kind !== 'reconciling') return state
      return { ...state, paths: state.paths.filter((p) => readableOrNull(p) !== null) }
    },
    text: syncText,
  }),

  'skills.status': cap({
    doors: ['ui', 'cli'],
    cli: {
      args: [],
      summary:
        'the skills and hooks this release would bring the vault, one path per line, and the release they came from',
    },
    params: noParams,
    run: (ctx): Promise<SkillsStatus> => deps.skillsStatus(ctx.remote),
    text: ({ pending, linked, release }) =>
      [
        release === null ? null : `From Holi ${release}.`,
        pending.length > 0
          ? pending.join('\n')
          : linked.length === 0
            ? 'Skills are up to date.'
            : null,
        linked.length === 0 ? null : [describeLinked(linked.length), ...linked].join('\n'),
      ]
        .filter((line) => line !== null)
        .join('\n'),
  }),

  'skills.update': cap({
    doors: ['ui', 'cli'],
    cli: {
      args: [],
      summary: "bring this release's skills and hooks into the vault, merged with its own changes",
    },
    writes: true,
    params: noParams,
    run: (ctx): Promise<SkillsUpdated> => deps.updateSkills(ctx.remote),
    text: (result) => result.summary,
  }),
})
