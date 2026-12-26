import { lstat, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { listTemplates, migrateTemplates } from '../main/templates'

const dirs: string[] = []
async function vault(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'holi-tpl-'))
  dirs.push(d)
  return d
}
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

async function seed(root: string, slug: string, manifest: unknown): Promise<void> {
  const dir = join(root, '.holi/document-templates', slug)
  await mkdir(dir, { recursive: true })
  const body = typeof manifest === 'string' ? manifest : JSON.stringify(manifest)
  await writeFile(join(dir, 'template.json'), body)
  await writeFile(join(dir, 'template.typ'), '#let doc(p, meta: (:), assets: "") = []')
}

describe('listTemplates', () => {
  it('returns [] when there is no templates dir', async () => {
    expect(await listTemplates(await vault())).toEqual([])
  })

  it('skips underscore-prefixed dirs even with a valid manifest (_brand foundation)', async () => {
    const root = await vault()
    await seed(root, 'proposal', { name: 'Proposal', fields: [] })
    await seed(root, '_brand', { name: 'Brand', fields: [] })
    const names = (await listTemplates(root)).map((t) => t.slug)
    expect(names).toEqual(['proposal'])
  })

  it('reads a template dir + manifest into a Template', async () => {
    const root = await vault()
    await seed(root, 'plain', { name: 'Plain', description: 'Clean.', fields: [] })
    const t = (await listTemplates(root))[0]!
    expect(t).toMatchObject({ name: 'Plain', description: 'Clean.', fields: [], slug: 'plain' })
    expect(t.dir).toBe(join(root, '.holi/document-templates/plain'))
  })

  it('normalizes fields and defaults label/required', async () => {
    const root = await vault()
    await seed(root, 'p', {
      name: 'P',
      fields: [{ key: 'date', label: 'Date', required: true }, { key: 'to' }],
    })
    const t = (await listTemplates(root))[0]!
    expect(t.fields).toEqual([
      { key: 'date', label: 'Date', type: 'text', required: true },
      { key: 'to', label: 'to', type: 'text', required: false },
    ])
  })

  it('parses type, default and options; unknown/missing type falls back to text', async () => {
    const root = await vault()
    await seed(root, 'typed', {
      name: 'Typed',
      fields: [
        { key: 'when', label: 'When', type: 'date', default: 'today' },
        { key: 'status', label: 'Status', type: 'select', options: ['Draft', 'Final'] },
        { key: 'count', label: 'Count', type: 'number' },
        { key: 'weird', label: 'Weird', type: 'nonsense' },
        { key: 'plain', label: 'Plain' },
      ],
    })
    const t = (await listTemplates(root))[0]!
    expect(t.fields).toEqual([
      { key: 'when', label: 'When', type: 'date', required: false, default: 'today' },
      {
        key: 'status',
        label: 'Status',
        type: 'select',
        required: false,
        options: ['Draft', 'Final'],
      },
      { key: 'count', label: 'Count', type: 'number', required: false },
      { key: 'weird', label: 'Weird', type: 'text', required: false },
      { key: 'plain', label: 'Plain', type: 'text', required: false },
    ])
  })

  it('a select with no usable options degrades to text', async () => {
    const root = await vault()
    await seed(root, 's', { name: 'S', fields: [{ key: 'x', type: 'select' }] })
    const t = (await listTemplates(root))[0]!
    expect(t.fields).toEqual([{ key: 'x', label: 'x', type: 'text', required: false }])
  })

  it('skips a dir with no manifest and a dir with invalid JSON', async () => {
    const root = await vault()
    await mkdir(join(root, '.holi/document-templates/nomanifest'), { recursive: true })
    await seed(root, 'broken', '{ not json')
    await seed(root, 'plain', { name: 'Plain', fields: [] })
    expect((await listTemplates(root)).map((t) => t.slug)).toEqual(['plain'])
  })

  it('sorts by display name', async () => {
    const root = await vault()
    await seed(root, 'z', { name: 'Zeta' })
    await seed(root, 'a', { name: 'Alpha' })
    expect((await listTemplates(root)).map((t) => t.name)).toEqual(['Alpha', 'Zeta'])
  })

  it('surfaces manifest warnings, still degrading the fields', async () => {
    const root = await vault()
    await seed(root, 'w', {
      name: 'W',
      fields: [
        { key: 'x', type: 'select' },
        { key: 'd', type: 'date', default: '2026-13-40' },
      ],
    })
    const t = (await listTemplates(root))[0]!
    expect(t.warnings.length).toBe(2)
    expect(t.warnings.some((w) => w.includes('select'))).toBe(true)
    expect(t.warnings.some((w) => w.includes('"d"'))).toBe(true)
    expect(t.fields[0]).toMatchObject({ key: 'x', type: 'text' })
    expect(t.fields[1]!.default).toBeUndefined()
  })

  it('reads a language code, and ignores anything else with a warning', async () => {
    const root = await vault()
    await seed(root, 'a', { name: 'A', language: 'EN', fields: [] })
    await seed(root, 'b', { name: 'B', language: 'english', fields: [] })
    const [a, b] = await listTemplates(root)
    expect(a!.language).toBe('en')
    expect(b!.language).toBeUndefined()
    expect(b!.warnings).toEqual([
      '"language" must be a language code such as "da" or "en", and was ignored',
    ])
  })

  it('a clean manifest has no warnings', async () => {
    const root = await vault()
    await seed(root, 'p', { name: 'P', fields: [{ key: 'a', type: 'text' }] })
    const t = (await listTemplates(root))[0]!
    expect(t.warnings).toEqual([])
  })
})

describe('linked templates', () => {
  it.each(['.holi', '.holi/document-templates'])(
    'refuses the templates when %s is a link, and an upgrade leaves them alone',
    async (linked) => {
      const root = await vault()
      await seed(root, 'report', { name: 'Report', fields: [] })
      await rename(join(root, linked), join(root, 'Shared'))
      await symlink(join(root, 'Shared'), join(root, linked))
      const manifest = join(root, '.holi/document-templates/report/template.json')
      const before = await readFile(manifest)

      await expect(listTemplates(root)).rejects.toMatchObject({
        code: 'FORBIDDEN',
        message: expect.stringContaining(linked),
      })
      await migrateTemplates(root, {})

      expect(await readFile(manifest)).toEqual(before)
      expect((await lstat(join(root, linked))).isSymbolicLink()).toBe(true)
    },
  )

  it('reads a linked manifest in the vault, and none that leads out', async () => {
    const root = await vault()
    const beside = await vault()
    for (const [slug, folder] of [
      ['inside', root],
      ['outside', beside],
    ] as const) {
      await seed(root, slug, {})
      const manifest = join(root, '.holi/document-templates', slug, 'template.json')
      await writeFile(join(folder, 'kept.json'), JSON.stringify({ name: slug }))
      await rm(manifest)
      await symlink(join(folder, 'kept.json'), manifest)
    }
    expect((await listTemplates(root)).map((t) => t.slug)).toEqual(['inside'])
  })
})

describe('migrateTemplates', () => {
  it('preserves user-owned templates and assets during Report upgrades', async () => {
    const root = await vault()
    await seed(root, 'custom', { name: 'Syv.ai report', fields: [] })
    const custom = join(root, '.holi/document-templates/custom')
    const asset = Buffer.from([0, 255, 12])
    await mkdir(join(custom, 'assets'))
    await writeFile(join(custom, 'assets/logo.bin'), asset)
    const manifest = await readFile(join(custom, 'template.json'))
    const template = await readFile(join(custom, 'template.typ'))

    await migrateTemplates(root, {})

    expect(await readFile(join(custom, 'template.json'))).toEqual(manifest)
    expect(await readFile(join(custom, 'template.typ'))).toEqual(template)
    expect(await readFile(join(custom, 'assets/logo.bin'))).toEqual(asset)
    expect(await listTemplates(root)).toEqual([
      expect.objectContaining({ name: 'Syv.ai report', slug: 'custom' }),
    ])
  })

  it('upgrades only the pristine previous Report Typst and preserves custom manifest fields', async () => {
    const root = await vault()
    const dir = join(root, '.holi/document-templates/report')
    await mkdir(dir, { recursive: true })
    const manifest = {
      name: 'Report',
      fields: [{ key: 'title', type: 'text', default: 'Existing default' }],
    }
    await writeFile(join(dir, 'template.json'), JSON.stringify(manifest))
    await writeFile(
      join(dir, 'template.typ'),
      await readFile(new URL('./fixtures/pre-client-report.typ', import.meta.url)),
    )
    const seed = {
      '.holi/document-templates/report/template.json': await readFile(
        new URL(
          '../main/vault/once/.holi/document-templates/report/template.json',
          import.meta.url,
        ),
        'utf8',
      ),
      '.holi/document-templates/report/template.typ': await readFile(
        new URL('../main/vault/once/.holi/document-templates/report/template.typ', import.meta.url),
        'utf8',
      ),
    }

    await migrateTemplates(root, seed)
    const upgradedTemplate = await readFile(join(dir, 'template.typ'), 'utf8')
    expect(upgradedTemplate).toContain('let client = meta.at("client", default: none)')
    expect(upgradedTemplate).toContain('#import "../_brand/brand.typ": *')
    expect(upgradedTemplate).toContain('image("../_brand/logo.png"')
    expect(JSON.parse(await readFile(join(dir, 'template.json'), 'utf8')).fields).toEqual([
      { key: 'title', type: 'text', default: 'Existing default' },
      { key: 'client', label: 'Client', type: 'text', required: false },
    ])
    const firstManifest = await readFile(join(dir, 'template.json'))
    await migrateTemplates(root, seed)
    expect(await readFile(join(dir, 'template.json'))).toEqual(firstManifest)
  })

  it('adds Client to every pristine historical Report while preserving its brand layout', async () => {
    const fixtures = [
      'pre-client-report.typ',
      'pre-client-report-outline.typ',
      'pre-client-report-danish-date.typ',
      'pre-client-report-initial.typ',
      'pre-client-report-numbered-outline.typ',
    ]
    const seed = {
      '.holi/document-templates/report/template.json': await readFile(
        new URL(
          '../main/vault/once/.holi/document-templates/report/template.json',
          import.meta.url,
        ),
        'utf8',
      ),
      '.holi/document-templates/report/template.typ': await readFile(
        new URL('../main/vault/once/.holi/document-templates/report/template.typ', import.meta.url),
        'utf8',
      ),
    }

    for (const fixture of fixtures) {
      const root = await vault()
      const dir = join(root, '.holi/document-templates/report')
      await mkdir(dir, { recursive: true })
      const original = await readFile(new URL(`./fixtures/${fixture}`, import.meta.url), 'utf8')
      await writeFile(join(dir, 'template.json'), JSON.stringify({ name: 'Report', fields: [] }))
      await writeFile(join(dir, 'template.typ'), original)

      await migrateTemplates(root, seed)

      const updated = await readFile(join(dir, 'template.typ'), 'utf8')
      expect(updated).toBe(
        original
          .replace(
            '  let title = meta.at("title", default: none)\n',
            '  let title = meta.at("title", default: none)\n  let client = meta.at("client", default: none)\n',
          )
          .replace(
            '      #if title != none { text(size: 30pt, weight: 800, fill: ink)[#title] }\n',
            '      #if title != none { text(size: 30pt, weight: 800, fill: ink)[#title] }\n      #if client != none { v(0.4cm); text(size: 12pt, fill: muted)[#client] }\n',
          ),
      )
      expect(updated).toContain('#import "../_brand/brand.typ": *')
      expect(updated).toContain('image("../_brand/logo.png"')
      expect(updated).toContain('#render-body(notePath, figures: (:))')
      expect(updated).toContain('meta.at("client", default: none)')
    }
  })

  it('adds Client to an existing customized manifest without replacing its fields or template', async () => {
    const root = await vault()
    const dir = join(root, '.holi/document-templates/report')
    const manifest = {
      name: 'Report',
      description: 'My report',
      fields: [{ key: 'title', label: 'Heading', type: 'text', default: 'My default' }],
    }
    await seed(root, 'report', manifest)
    const customTemplate = 'custom Typst stays byte-for-byte'
    await writeFile(join(dir, 'template.typ'), customTemplate)

    await migrateTemplates(root, {
      '.holi/document-templates/report/template.json': JSON.stringify({
        name: 'Report',
        fields: [],
      }),
      '.holi/document-templates/report/template.typ': 'new stock template',
    })
    const updated = JSON.parse(await readFile(join(dir, 'template.json'), 'utf8'))
    expect(updated).toMatchObject({ name: 'Report', description: 'My report' })
    expect(updated.fields).toEqual([
      { key: 'title', label: 'Heading', type: 'text', default: 'My default' },
      { key: 'client', label: 'Client', type: 'text', required: false },
    ])
    expect(await readFile(join(dir, 'template.typ'), 'utf8')).toBe(customTemplate)
    const manifestBytes = await readFile(join(dir, 'template.json'))
    await migrateTemplates(root, {})
    expect(await readFile(join(dir, 'template.json'))).toEqual(manifestBytes)
  })
})
