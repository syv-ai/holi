import { constants } from 'node:fs'
import { copyFile, lstat, mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, sep } from 'node:path'
import {
  isMachineStatePath,
  isSecretPath,
  localDate,
  numberedPath,
  vaultRelPath,
} from '@holi/shared'
import { resolveRelative } from '@holi/shared/path-safety-node'
import {
  cap,
  CapabilityError,
  noParams,
  optionalStringParam,
  paramsObject,
  pathParams,
  stringParam,
  type CapabilityTable,
} from '../../../main/plugin-api'
import { commentThreadsJson, formatCommentThreads } from '../shared/pdf-comments'
import { fieldValuesFor, missingRequired } from '../shared/pdf-fields'
import { pdfCommentsInVault } from './comments'
import type { DrawDiagrams } from './mermaid'
import { renderPdf } from './render'
import type { SignatureStore } from './signatures'
import { listTemplates, refuseTemplateLinks } from './templates'

function dated<C extends { created: string | null; modified: string | null }>(c: C) {
  const date = (iso: string | null) => (iso === null ? null : new Date(iso))
  return { ...c, created: date(c.created), modified: date(c.modified) }
}

export const PDF_NAMESPACES = ['pdf'] as const

export interface PdfCapabilityDeps {
  signatures: SignatureStore
  typst(): Promise<string | null>
  diagrams: DrawDiagrams
}

function sizeText(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function renderParams(raw: unknown): {
  path: string
  template: string
  out?: string
  unique: boolean
  meta: Record<string, string>
} {
  const { path, template, out, unique, meta, ...fields } = paramsObject(raw)
  const p = { path, template, out }
  const outPath = optionalStringParam(p, 'out')
  if (unique !== undefined && typeof unique !== 'boolean') {
    throw new CapabilityError('BAD_REQUEST', 'unique must be a boolean')
  }
  if (unique === true && outPath !== undefined) {
    throw new CapabilityError('BAD_REQUEST', 'unique names the PDF beside the note: give no out')
  }
  return {
    path: stringParam(p, 'path'),
    template: optionalStringParam(p, 'template') ?? 'plain',
    ...(outPath === undefined ? {} : { out: outPath }),
    unique: unique === true,
    meta: { ...metaOf(meta), ...metaOf(fields) },
  }
}

function metaOf(m: unknown): Record<string, string> {
  if (m === undefined || m === null) return {}
  if (typeof m !== 'object' || Array.isArray(m)) {
    throw new CapabilityError('BAD_REQUEST', 'meta must be an object')
  }
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(m as Record<string, unknown>)) {
    if (typeof v !== 'string') {
      throw new CapabilityError('BAD_REQUEST', `meta value for ${k} must be a string`)
    }
    out[k] = v
  }
  return out
}

function vaultPathOf(root: string, abs: string): string | null {
  const rel = relative(root, abs)
  if (!rel || rel.startsWith('..') || rel === abs) return null
  try {
    return vaultRelPath(rel.split(sep).join('/'))
  } catch {
    return null
  }
}

async function inVault(root: string, rel: string): Promise<string> {
  try {
    return await resolveRelative(root, rel)
  } catch (err) {
    throw new CapabilityError('BAD_REQUEST', `${rel}: ${(err as Error).message}`)
  }
}

async function candidateLocation(
  root: string,
  realRoot: string,
  rel: string,
): Promise<{ candidate: string; parent: string; abs: string }> {
  const candidate = vaultRelPath(rel)
  const slash = candidate.lastIndexOf('/')
  const parentRel = slash === -1 ? '' : candidate.slice(0, slash)
  const leaf = slash === -1 ? candidate : candidate.slice(slash + 1)
  const parent = parentRel ? await inVault(root, parentRel) : realRoot
  return { candidate, parent, abs: join(parent, leaf) }
}

function refusePrivate(rels: (string | null)[]): void {
  for (const rel of rels) {
    if (rel !== null && (isSecretPath(rel) || isMachineStatePath(rel))) {
      throw new CapabilityError('BAD_REQUEST', `${rel} is a secret or machine-state path`)
    }
  }
}

const MAX_NUMBERED = 999

async function placeBeside(
  root: string,
  realRoot: string,
  rel: string,
  tmp: string,
): Promise<string> {
  for (let n = 1; n <= MAX_NUMBERED; n++) {
    const location = await candidateLocation(root, realRoot, numberedPath(rel, n))
    const { candidate, parent, abs } = location
    refusePrivate([candidate, vaultPathOf(realRoot, parent), vaultPathOf(realRoot, abs)])

    try {
      await lstat(abs)
      continue
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    }

    try {
      await copyFile(tmp, abs, constants.COPYFILE_EXCL)
      return abs
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
    }
  }
  throw new CapabilityError('CONFLICT', `${rel}: no free name beside it`)
}

async function isSymlink(abs: string): Promise<boolean> {
  return lstat(abs).then(
    (s) => s.isSymbolicLink(),
    () => false,
  )
}

export function pdfCapabilities(deps: PdfCapabilityDeps) {
  const typst = async (): Promise<string> => {
    const bin = await deps.typst()
    if (bin === null) throw new CapabilityError('UNAVAILABLE', 'typst is not available')
    return bin
  }

  return {
    'pdf.comments': cap({
      doors: ['cli'],
      cli: {
        args: ['path'],
        summary: "a vault PDF's comments: page, mark, marked text, author, dates and replies",
      },
      params: pathParams,
      run: async (ctx, { path }) => {
        const result = await pdfCommentsInVault(ctx.root, path)
        if (!result.ok) throw new CapabilityError('BAD_REQUEST', result.error)
        return commentThreadsJson(result.path, result.threads)
      },
      text: ({ path, threads }) =>
        formatCommentThreads(
          path,
          threads.map((t) => ({ ...dated(t), replies: t.replies.map(dated) })),
        ),
    }),

    'pdf.typst': cap({
      doors: ['cli'],
      cli: { args: [], summary: "the Typst binary's path, downloading it on first use" },
      params: noParams,
      run: async () => typst(),
      text: (bin) => bin,
    }),

    'pdf.templates': cap({
      doors: ['ui', 'cli'],
      cli: { args: [], summary: 'list the PDF templates in this vault' },
      params: noParams,
      run: async (ctx) =>
        (await listTemplates(ctx.root)).map(({ name, slug, description, fields, warnings }) => ({
          name,
          slug,
          description,
          fields,
          warnings,
        })),
    }),

    'pdf.render': cap({
      doors: ['ui', 'cli'],
      cli: {
        args: ['path', 'template?'],
        summary:
          'render a note to a PDF through a template (default plain): [--out <path>], [--<field> <value>]',
      },
      params: renderParams,
      run: async (ctx, { path, template, out, unique, meta }) => {
        const noteAbs = await inVault(ctx.root, path)
        const realRoot = await realpath(ctx.root)
        refusePrivate([vaultRelPath(path), vaultPathOf(realRoot, noteAbs)])
        const templates = await listTemplates(ctx.root)
        const tpl = templates.find((t) => t.slug === template)
        if (tpl === undefined) {
          const known = templates.map((t) => t.slug).join(', ')
          throw new CapabilityError('NOT_FOUND', `template ${template} (the vault has: ${known})`)
        }
        const unknown = Object.keys(meta).filter((k) => !tpl.fields.some((f) => f.key === k))
        if (unknown.length > 0) {
          const known = tpl.fields.map((f) => f.key).join(', ') || 'none'
          throw new CapabilityError(
            'BAD_REQUEST',
            `not a field of ${template}: ${unknown.join(', ')} (its fields: ${known})`,
          )
        }
        if (out !== undefined && !/\.pdf$/i.test(out)) {
          throw new CapabilityError('BAD_REQUEST', 'out must end in .pdf')
        }
        const outside = out !== undefined && isAbsolute(out)
        const pdfRel = out ?? path.replace(/\.(md|markdown)$/i, '') + '.pdf'
        const location = unique ? await candidateLocation(ctx.root, realRoot, pdfRel) : null
        const pdfPath = outside ? pdfRel : (location?.abs ?? (await inVault(ctx.root, pdfRel)))
        refusePrivate([
          outside ? vaultPathOf(ctx.root, pdfPath) : vaultRelPath(pdfRel),
          ...(unique && location !== null
            ? [vaultPathOf(realRoot, location.parent), vaultPathOf(realRoot, location.abs)]
            : [vaultPathOf(realRoot, pdfPath)]),
        ])
        if (!unique && (await isSymlink(outside ? pdfRel : join(ctx.root, vaultRelPath(pdfRel))))) {
          throw new CapabilityError('BAD_REQUEST', `${pdfRel} is a symlink`)
        }
        const note = await readFile(noteAbs, 'utf8').catch(() => null)
        if (note === null) throw new CapabilityError('NOT_FOUND', path)
        const values = {
          ...fieldValuesFor(tpl.fields, vaultRelPath(path), note, localDate(new Date())),
          ...meta,
        }
        const missing = missingRequired(tpl.fields, values)
        if (missing.length > 0) {
          throw new CapabilityError(
            'BAD_REQUEST',
            `${template} needs ${missing.map((f) => f.key).join(', ')}`,
          )
        }
        await refuseTemplateLinks(ctx.root, tpl.slug)
        const typstBin = await typst()
        const aside = unique ? await mkdtemp(join(tmpdir(), 'holi-pdf-out-')) : null
        try {
          const made = aside === null ? pdfPath : join(aside, 'out.pdf')
          const { warnings } = await renderPdf({
            typstBin,
            vaultRoot: ctx.root,
            templateDir: tpl.dir,
            ...(tpl.language === undefined ? {} : { language: tpl.language }),
            notePath: noteAbs,
            outPath: made,
            fields: tpl.fields,
            meta: values,
            diagrams: deps.diagrams,
          })
          const placed =
            aside === null ? pdfPath : await placeBeside(ctx.root, realRoot, pdfRel, made)
          const { size } = await stat(placed)
          const vaultPath = vaultPathOf(ctx.root, placed) ?? vaultPathOf(realRoot, placed)
          return { pdfPath: placed, vaultPath, bytes: size, warnings }
        } finally {
          if (aside !== null) await rm(aside, { recursive: true, force: true })
        }
      },
      text: ({ pdfPath, vaultPath, bytes, warnings }) =>
        [`${vaultPath ?? pdfPath} (${sizeText(bytes)})`, ...warnings].join('\n'),
    }),

    'pdf.signatures': cap({
      doors: ['ui'],
      params: noParams,
      run: async () => deps.signatures.read(),
    }),

    'pdf.saveSignatures': cap({
      doors: ['ui'],
      params: (raw: unknown) => ({ entriesJson: stringParam(paramsObject(raw), 'entriesJson') }),
      run: async (_ctx, { entriesJson }) => {
        try {
          await deps.signatures.write(entriesJson)
        } catch (err) {
          throw new CapabilityError('BAD_REQUEST', (err as Error).message)
        }
        return { ok: true as const }
      },
    }),
  } satisfies CapabilityTable
}

export type PdfCapabilities = ReturnType<typeof pdfCapabilities>
