import { createHash } from 'node:crypto'
import { readdir, readFile, readlink } from 'node:fs/promises'
import { join } from 'node:path'
import {
  APP_LOG_FILE,
  DATA_DIR,
  isAppPrivatePath,
  isLocalOnlyPath,
  sameLogin,
  vaultRelPath,
} from '@holi/shared'
import {
  APP_MANIFEST_FILE,
  parseAppManifest,
  type AppAffordance,
  type AppManifest,
} from '../shared/manifest'
import { CapabilityError, jsonFileStore, runGit, type Admit } from '../../../main/plugin-api'

/** @public */
export const GRANT_TTL_MS = 30 * 24 * 60 * 60 * 1000

interface AffordanceStatus {
  affordance: AppAffordance
  granted: boolean
}

interface GrantStatus {
  expiresAt: number | null
  codeHash: string
  affordances: AffordanceStatus[]
}

export interface AppGrants {
  status(remote: string, root: string, bundle: string): Promise<GrantStatus>
  grant(
    remote: string,
    root: string,
    bundle: string,
    affordances: string[],
    codeHash: string,
  ): Promise<boolean>
}

interface GrantRecord {
  expiresAt: number
  codeHash: string
}

type GrantFile = Record<string, GrantRecord>

/** @public */
export async function bundleCodeHash(root: string, bundle: string): Promise<string> {
  const hash = createHash('sha256')
  const walk = async (rel: string): Promise<void> => {
    const entries = await readdir(join(root, bundle, rel), { withFileTypes: true }).catch(() => [])
    entries.sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : 0))
    for (const e of entries) {
      const path = rel === '' ? e.name : `${rel}/${e.name}`
      if (rel === '' && isAppPrivatePath(e.name)) continue
      const abs = join(root, bundle, path)
      if (e.isSymbolicLink()) {
        const target = await readlink(abs).catch(() => '')
        hash.update(`${JSON.stringify(['link', path, target])}\n`)
      } else if (e.isDirectory()) {
        hash.update(`${JSON.stringify(['dir', path])}\n`)
        await walk(path)
      } else {
        const bytes = await readFile(abs).catch(() => null)
        const digest =
          bytes === null ? 'unreadable' : createHash('sha256').update(bytes).digest('hex')
        hash.update(`${JSON.stringify(['file', path, digest])}\n`)
      }
    }
  }
  await walk('')
  return hash.digest('hex')
}

async function isPersonal(root: string, bundle: string): Promise<boolean> {
  if (!isLocalOnlyPath(bundle)) return false
  const tracked = await runGit(root, ['ls-files', '--', bundle]).catch(() => null)
  return tracked !== null && tracked.trim() === ''
}

export interface BundleCommit {
  sha: string
  author: string
  email: string
  date: string
}

export async function bundleAuthorship(
  root: string,
  bundle: string,
): Promise<{ added: BundleCommit | null; last: BundleCommit | null }> {
  const out = await runGit(root, [
    'log',
    '--format=%H%x1f%an%x1f%ae%x1f%aI',
    '--',
    `:(literal)${bundle}`,
    `:(exclude,literal)${bundle}/${DATA_DIR}`,
    `:(exclude,literal)${bundle}/${APP_LOG_FILE}`,
  ]).catch(() => '')
  const commits = out
    .split('\n')
    .filter((line) => line !== '')
    .map((line): BundleCommit => {
      const [sha = '', author = '', email = '', date = ''] = line.split('\x1f')
      return { sha, author, email, date }
    })
  return { added: commits.at(-1) ?? null, last: commits[0] ?? null }
}

export function commitLogin(commit: BundleCommit, members: readonly string[]): string | null {
  const noreply = /^(?:\d+\+)?([A-Za-z0-9-]+)@users\.noreply\.github\.com$/i.exec(commit.email)
  if (noreply !== null) return noreply[1]!
  return members.find((login) => sameLogin(login, commit.author)) ?? null
}

export async function manifestOf(root: string, bundle: string): Promise<AppManifest | null> {
  const text = await readFile(
    join(root, vaultRelPath(`${bundle}/${APP_MANIFEST_FILE}`)),
    'utf8',
  ).catch(() => null)
  return text === null ? null : parseAppManifest(text)
}

async function declaredAffordances(root: string, bundle: string): Promise<AppAffordance[]> {
  return (await manifestOf(root, bundle))?.dangerouslyAllow ?? []
}

const keyOf = (remote: string, bundle: string, affordance: string) =>
  JSON.stringify([remote, bundle, affordance])

function parseGrants(parsed: unknown): GrantFile {
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
  const out: GrantFile = {}
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    const r = value as Partial<GrantRecord> | null
    if (typeof r?.expiresAt === 'number' && typeof r.codeHash === 'string') {
      out[key] = { expiresAt: r.expiresAt, codeHash: r.codeHash }
    }
  }
  return out
}

export function createAppGrants(
  path: string,
  now: () => number = Date.now,
  codeHashOf: typeof bundleCodeHash = bundleCodeHash,
): AppGrants {
  const store = jsonFileStore(path, parseGrants)

  return {
    async status(remote, root, bundle) {
      const [declared, codeHash] = await Promise.all([
        declaredAffordances(root, bundle),
        codeHashOf(root, bundle),
      ])
      if (declared.length === 0) return { codeHash, affordances: [], expiresAt: null }
      if (await isPersonal(root, bundle)) {
        return {
          codeHash,
          expiresAt: null,
          affordances: declared.map((affordance) => ({ affordance, granted: true })),
        }
      }
      const file = await store.read()
      let expiresAt: number | null = null
      const affordances = declared.map((affordance) => {
        const record = file[keyOf(remote, bundle, affordance)]
        const granted =
          record !== undefined && record.expiresAt > now() && record.codeHash === codeHash
        if (granted) expiresAt = Math.min(expiresAt ?? Infinity, record.expiresAt)
        return { affordance, granted }
      })
      return { codeHash, affordances, expiresAt }
    },

    async grant(remote, root, bundle, affordances, shownHash) {
      const codeHash = await codeHashOf(root, bundle)
      if (codeHash !== shownHash) return false
      const declared = await declaredAffordances(root, bundle)
      const chosen = declared.filter((a) => affordances.includes(a))
      if (chosen.length === 0) return true
      await store.update((file) => {
        const next = Object.fromEntries(
          Object.entries(file).filter(([, record]) => record.expiresAt > now()),
        )
        for (const affordance of chosen) {
          next[keyOf(remote, bundle, affordance)] = { expiresAt: now() + GRANT_TTL_MS, codeHash }
        }
        return next
      })
      return true
    },
  }
}

export function admitApps(grants: AppGrants): Admit {
  return async (ctx, affordance) => {
    const bundle = ctx.bundle
    if (bundle === null) throw new CapabilityError('BAD_REQUEST', 'only an app may ask')
    const status = (await grants.status(ctx.remote, ctx.root, bundle)).affordances.find(
      (s) => s.affordance === affordance,
    )
    if (status === undefined) {
      throw new CapabilityError(
        'FORBIDDEN',
        `add "dangerously-allow: [${affordance}]" to ${bundle}/app.yaml to read ${affordance}`,
      )
    }
    if (!status.granted) {
      throw new CapabilityError(
        'FORBIDDEN',
        `reading ${affordance} is not approved on this machine`,
      )
    }
  }
}
