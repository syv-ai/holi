import { readFile } from 'node:fs/promises'
import sharp from 'sharp'
import { vaultRelPath } from '@holi/shared'
import { absPathFor, writeAtomic } from '../vault-files'
import type { StagedChanges } from './staged'
import type { TransformResult } from './relink'

const MIN_BYTES = 200 * 1024
const MAX_WIDTH = 3840
const MAX_HEIGHT = 2160
const MIN_PALETTE_PSNR = 38
const JPEG_QUALITY = 85
const MIN_SAVING = 0.1

const IMAGE = /\.(png|jpe?g)$/i

function psnr(a: Buffer, b: Buffer): number {
  let sum = 0
  for (let i = 0; i < a.length; i++) {
    const d = a[i]! - b[i]!
    sum += d * d
  }
  const mse = sum / a.length
  return mse === 0 ? Infinity : 10 * Math.log10((255 * 255) / mse)
}

const rgba = (input: Buffer) =>
  sharp(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true })

/** @public */
export async function shrinkImage(bytes: Buffer, name: string): Promise<Buffer | null> {
  if (bytes.length < MIN_BYTES || !IMAGE.test(name)) return null
  const meta = await sharp(bytes)
    .metadata()
    .catch(() => null)
  if (meta === null || (meta.pages ?? 1) > 1) return null

  const base = sharp(bytes)
    .rotate()
    .resize({ width: MAX_WIDTH, height: MAX_HEIGHT, fit: 'inside', withoutEnlargement: true })
    .keepIccProfile()

  let out: Buffer
  if (/\.png$/i.test(name)) {
    const full = await base.clone().png({ compressionLevel: 9, adaptiveFiltering: true }).toBuffer()
    const palette = await base
      .clone()
      .png({ palette: true, colours: 256, dither: 1, effort: 10, compressionLevel: 9 })
      .toBuffer()
    const [a, b] = await Promise.all([rgba(full), rgba(palette)])
    out = psnr(a.data, b.data) >= MIN_PALETTE_PSNR && palette.length < full.length ? palette : full
  } else {
    out = await base.jpeg({ quality: JPEG_QUALITY, mozjpeg: true }).toBuffer()
  }
  return out.length <= bytes.length * (1 - MIN_SAVING) ? out : null
}

export async function shrinkImages(root: string, staged: StagedChanges): Promise<TransformResult> {
  const targets = [...staged.added, ...staged.modified, ...staged.renamed.map((r) => r.to)]
  const changed: string[] = []
  let before = 0
  let after = 0

  for (const path of [...new Set(targets)].sort()) {
    if (!IMAGE.test(path)) continue
    const rel = vaultRelPath(path)
    const bytes = await readFile(absPathFor(root, rel)).catch(() => null)
    if (bytes === null) continue
    const smaller = await shrinkImage(bytes, path)
    if (smaller === null) continue
    await writeAtomic(root, rel, smaller)
    changed.push(path)
    before += bytes.length
    after += smaller.length
  }

  const mb = (n: number) => (n / 1024 / 1024).toFixed(1)
  return {
    changed,
    notes:
      changed.length === 0
        ? []
        : [`shrink-images: ${changed.length} image(s), ${mb(before)} MB to ${mb(after)} MB`],
  }
}
