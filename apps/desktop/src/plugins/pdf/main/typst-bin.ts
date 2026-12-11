import { execFile } from 'node:child_process'
import { access, chmod, constants, copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)

/** @public */
export const TYPST_VERSION = '0.14.1'

interface ResolveTypstOpts {
  cacheDir?: string
}

/** @public */
export async function resolveTypstBin(opts: ResolveTypstOpts = {}): Promise<string | null> {
  const override = process.env.TYPST_BIN
  if (override) return override
  if (opts.cacheDir) {
    const cached = cachedBinPath(opts.cacheDir)
    if (await isExecutable(cached)) return cached
  }
  return onPath()
}

async function onPath(): Promise<string | null> {
  const cmd = process.platform === 'win32' ? 'where' : 'which'
  try {
    const { stdout } = await exec(cmd, ['typst'])
    const first = stdout.split(/\r?\n/).find((l) => l.trim() !== '')
    return first?.trim() ?? null
  } catch {
    return null
  }
}

interface TypstAsset {
  archive: string
  binInArchive: string
  format: 'tar.xz' | 'zip'
}

const TARGETS: Record<string, { triple: string; format: 'tar.xz' | 'zip' }> = {
  'darwin/arm64': { triple: 'aarch64-apple-darwin', format: 'tar.xz' },
  'darwin/x64': { triple: 'x86_64-apple-darwin', format: 'tar.xz' },
  'linux/x64': { triple: 'x86_64-unknown-linux-musl', format: 'tar.xz' },
  'linux/arm64': { triple: 'aarch64-unknown-linux-musl', format: 'tar.xz' },
  'win32/x64': { triple: 'x86_64-pc-windows-msvc', format: 'zip' },
}

/** @public */
export function typstReleaseAsset(platform: string, arch: string): TypstAsset {
  const target = TARGETS[`${platform}/${arch}`]
  if (target === undefined) throw new Error(`no typst release for ${platform}/${arch}`)
  const dir = `typst-${target.triple}`
  const bin = platform === 'win32' ? 'typst.exe' : 'typst'
  return {
    archive: `${dir}.${target.format}`,
    binInArchive: `${dir}/${bin}`,
    format: target.format,
  }
}

/** @public */
export function typstDownloadUrl(asset: TypstAsset, version = TYPST_VERSION): string {
  return `https://github.com/typst/typst/releases/download/v${version}/${asset.archive}`
}

/** @public */
export function cachedBinPath(cacheDir: string): string {
  const bin = process.platform === 'win32' ? 'typst.exe' : 'typst'
  return join(cacheDir, `typst-${TYPST_VERSION}`, bin)
}

async function isExecutable(p: string): Promise<boolean> {
  return access(p, constants.X_OK).then(
    () => true,
    () => false,
  )
}

async function ensureTypst(opts: ResolveTypstOpts = {}): Promise<string | null> {
  const existing = await resolveTypstBin(opts)
  if (existing !== null) return existing
  if (!opts.cacheDir) return null
  return downloadTypst(opts.cacheDir)
}

export function sharedTypst(cacheDir: string): () => Promise<string | null> {
  let pending: Promise<string | null> | null = null
  return () => {
    pending ??= ensureTypst({ cacheDir }).finally(() => {
      pending = null
    })
    return pending
  }
}

async function downloadTypst(cacheDir: string): Promise<string | null> {
  const asset = typstReleaseAsset(process.platform, process.arch)
  const scratch = await mkdtemp(join(tmpdir(), 'holi-typst-dl-'))
  try {
    const res = await fetch(typstDownloadUrl(asset))
    if (!res.ok) return null
    const archivePath = join(scratch, asset.archive)
    await writeFile(archivePath, Buffer.from(await res.arrayBuffer()))
    await extract(archivePath, scratch, asset.format)

    const dest = cachedBinPath(cacheDir)
    await mkdir(dirname(dest), { recursive: true })
    await copyFile(join(scratch, asset.binInArchive), dest)
    await chmod(dest, 0o755)

    const { stdout } = await exec(dest, ['--version'])
    if (!stdout.includes(TYPST_VERSION)) {
      await rm(dest, { force: true })
      return null
    }
    return dest
  } catch {
    return null
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

async function extract(archivePath: string, into: string, format: 'tar.xz' | 'zip'): Promise<void> {
  if (format === 'zip') {
    await exec('powershell', [
      '-NoProfile',
      '-Command',
      `Expand-Archive -Path "${archivePath}" -DestinationPath "${into}" -Force`,
    ])
  } else {
    await exec('tar', ['-xf', archivePath, '-C', into])
  }
}
