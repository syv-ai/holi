import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { exactPath } from '@holi/shared/path-safety-node'
import { parseHoliLink, type VaultEntry } from '@holi/shared'

type HoliLinkCheckResult =
  | { ok: true; remote: string; path: string; kind: 'file' | 'directory'; heading?: string }
  | { ok: false; message: string; detail: string }

async function pathOnDisk(root: string, path: string): Promise<string | null> {
  const names = path.split('/')
  const found: string[] = []
  for (const [i, name] of names.entries()) {
    const entries = await readdir(join(root, ...found), { withFileTypes: true }).catch(() => [])
    const entry =
      entries.find((e) => e.name === name) ?? entries.find((e) => e.name.normalize('NFC') === name)
    if (entry === undefined || (i < names.length - 1 && !entry.isDirectory())) return null
    found.push(entry.name)
  }
  return found.join('/')
}

async function checkHoliLink(
  url: string,
  vaults: () => Promise<readonly VaultEntry[]>,
): Promise<HoliLinkCheckResult> {
  const parsed = parseHoliLink(url)
  if (!parsed.ok)
    return { ok: false, message: 'This link cannot be opened.', detail: parsed.reason }
  const { remote, path, heading } = parsed.link
  const entry = (await vaults()).find(
    (vault) => vault.remote.toLowerCase() === remote.toLowerCase(),
  )
  if (entry === undefined) {
    return {
      ok: false,
      message: `${remote} is not on this computer.`,
      detail: 'Add the vault with Add vault… in the vault menu, then open the link again.',
    }
  }
  const onDisk = await pathOnDisk(entry.path, path)
  const abs = onDisk === null ? null : await exactPath(entry.path, onDisk)
  const kind =
    abs === null
      ? null
      : await stat(abs).then(
          (result) => {
            if (result.isFile()) return 'file' as const
            if (result.isDirectory()) return 'directory' as const
            return null
          },
          () => null,
        )
  if (onDisk === null || kind === null) {
    return {
      ok: false,
      message: `${path} is not in ${remote}.`,
      detail: 'It may have been moved or deleted, or it has not synced to this computer yet.',
    }
  }
  return {
    ok: true,
    remote: entry.remote,
    path: onDisk,
    kind,
    ...(kind === 'file' && heading !== undefined ? { heading } : {}),
  }
}

export async function openHoliLink(
  url: string,
  deps: {
    vaults: () => Promise<readonly VaultEntry[]>
    showPath: (
      remote: string,
      path: string,
      options: { heading?: string; kind?: 'directory' },
    ) => void
  },
): Promise<{ ok: true } | { ok: false; message: string; detail: string }> {
  const result = await checkHoliLink(url, deps.vaults)
  if (!result.ok) return result
  const { remote, path, heading, kind } = result
  deps.showPath(remote, path, { heading, ...(kind === 'directory' ? { kind } : {}) })
  return { ok: true }
}
