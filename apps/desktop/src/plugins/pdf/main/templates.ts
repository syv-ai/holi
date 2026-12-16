import { createHash, randomUUID } from 'node:crypto'
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  rename,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { join } from 'node:path'
import { parseFields, type TemplateField } from '../shared/template-fields'
import { vaultRelPath } from '@holi/shared'
import { exactPath } from '@holi/shared/path-safety-node'

export interface Template {
  name: string
  description: string
  fields: TemplateField[]
  language?: string
  warnings: string[]
  dir: string
  slug: string
}

function parseLanguage(raw: unknown, warnings: string[]): string | undefined {
  if (raw === undefined) return undefined
  if (typeof raw === 'string' && /^[a-z]{2,3}$/i.test(raw)) return raw.toLowerCase()
  warnings.push('"language" must be a language code such as "da" or "en", and was ignored')
  return undefined
}

const TEMPLATES_REL = '.holi/document-templates'
const REPORT_SLUG = 'report'
const PRE_CLIENT_REPORT_SHA256 = new Set([
  '48643bf402a24b07a24b1c9bfcef183847974b3244ec3b186fccce660c0f19af',
  'ac6d9af8f78a7de66079e0c6c835005c5235516987d661a10b3a280888f636e2',
  'f3ccd00ba365479fb3d1b7f5565f0690f6ad627974f0e7f037dec5594ae59294',
  '62b385ae6e3712b5c8cf1cfbcb8f8e0fceb3e6fcce325a3d7dd449b30dad2740',
  '79721f89dfc801a755fdd8629215d0d55e97f7e4d2f520f919bca19f4a2797c8',
])
const PRE_CLIENT_MANIFEST_SHA256 =
  'a7443bc06f68771ff3e6c8667d9880bae3cf0c33bae863340bae194d8274bd63'
const CLIENT_FIELD = { key: 'client', label: 'Client', type: 'text', required: false }

export async function listTemplates(vaultRoot: string): Promise<Template[]> {
  const base = join(vaultRoot, TEMPLATES_REL)
  const entries = await readdir(base, { withFileTypes: true }).catch(() => [])
  const templates: Template[] = []
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('_')) continue
    const dir = join(base, e.name)
    const raw = await readFile(join(dir, 'template.json'), 'utf8').catch(() => null)
    if (raw === null) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      continue
    }
    if (typeof parsed !== 'object' || parsed === null) continue
    const m = parsed as Record<string, unknown>
    if (typeof m.name !== 'string') continue
    const { fields, warnings } = parseFields(m.fields)
    const language = parseLanguage(m.language, warnings)
    templates.push({
      name: m.name,
      description: typeof m.description === 'string' ? m.description : '',
      fields,
      ...(language === undefined ? {} : { language }),
      warnings,
      dir,
      slug: e.name,
    })
  }
  return templates.sort((a, b) => a.name.localeCompare(b.name))
}

export async function migrateTemplates(
  root: string,
  seed: Record<string, string | Uint8Array>,
  signal?: AbortSignal,
): Promise<void> {
  const safe = async (rel: string) => {
    const valid = vaultRelPath(rel)
    const exact = await exactPath(root, valid)
    if (exact === null) throw new Error(`unsafe template migration path: ${rel}`)
    return exact
  }
  const check = () => {
    if (signal?.aborted) throw new Error('PDF template migration cancelled')
  }
  await upgradeReport(seed, safe, check)
}

async function upgradeReport(
  seed: Record<string, string | Uint8Array>,
  safe: (rel: string) => Promise<string>,
  check: () => void,
): Promise<void> {
  const dir = `${TEMPLATES_REL}/${REPORT_SLUG}`
  const manifestRel = `${dir}/template.json`
  const templateRel = `${dir}/template.typ`
  const replace = async (rel: string, bytes: Buffer): Promise<void> => {
    const tempRel = `${dir}/.${rel.slice(rel.lastIndexOf('/') + 1)}-${randomUUID()}.local.tmp`
    try {
      const tempPath = await safe(tempRel)
      check()
      await writeFile(tempPath, bytes, { flag: 'wx' })
      const destination = await safe(rel)
      const current = await lstat(destination)
      if (!current.isFile() || current.isSymbolicLink())
        throw new Error(`unsafe template migration path: ${rel}`)
      check()
      await rename(tempPath, destination)
    } finally {
      await unlink(await safe(tempRel)).catch(() => undefined)
    }
  }

  try {
    const manifestPath = await safe(manifestRel)
    const stat = await lstat(manifestPath)
    if (stat.isFile() && !stat.isSymbolicLink()) {
      const raw = await readFile(manifestPath, 'utf8')
      const manifest: unknown = JSON.parse(raw)
      if (manifest && typeof manifest === 'object' && !Array.isArray(manifest)) {
        const value = manifest as Record<string, unknown>
        if (value.fields === undefined) value.fields = []
        if (
          Array.isArray(value.fields) &&
          !value.fields.some(
            (field) =>
              field &&
              typeof field === 'object' &&
              (field as Record<string, unknown>).key === 'client',
          )
        ) {
          value.fields.push(CLIENT_FIELD)
          await replace(manifestRel, Buffer.from(`${JSON.stringify(value, null, 2)}\n`))
        }
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && !(error instanceof SyntaxError))
      throw error
  }

  const seededTemplate = seed[templateRel]
  if (seededTemplate === undefined) return
  let templatePath: string
  try {
    templatePath = await safe(templateRel)
    const stat = await lstat(templatePath)
    if (!stat.isFile() || stat.isSymbolicLink()) return
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  const previous = await readFile(templatePath, 'utf8')
  if (!PRE_CLIENT_REPORT_SHA256.has(createHash('sha256').update(previous).digest('hex'))) return

  const withClient = previous
    .replace(
      '  let title = meta.at("title", default: none)\n',
      '  let title = meta.at("title", default: none)\n  let client = meta.at("client", default: none)\n',
    )
    .replace(
      '      #if title != none { text(size: 30pt, weight: 800, fill: ink)[#title] }\n',
      '      #if title != none { text(size: 30pt, weight: 800, fill: ink)[#title] }\n      #if client != none { v(0.4cm); text(size: 12pt, fill: muted)[#client] }\n',
    )
  if (withClient === previous) return

  await replace(templateRel, Buffer.from(withClient))
}
