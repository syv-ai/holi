import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createHolis, type Holis } from '../main/holis'
import { holisStore } from '../main/store'

const vault = () => ({ remote: 'ada/notes', root })
const OTHER_VAULT = {
  'ada/other': { '.holi/holis/mail/holi.yaml': { approved: 'a1b2', runs: [] } },
}
let root: string
let data: string
let file: string
let logged: { level: string; detail?: string }[]
let holis: Holis

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'holi-holis-'))
  data = await mkdtemp(join(tmpdir(), 'holi-holis-data-'))
  file = join(data, 'holis.json')
  logged = []
  const dir = join(root, '.holi/holis/proposal')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'holi.yaml'), 'name: Proposal\nmodel: sonnet\n')
  await writeFile(join(dir, 'SOUL.md'), '# Soul\n\nWrite a proposal.\n')
  holis = createHolis({
    signApproval: (remote, path, digest) => JSON.stringify([remote, path, digest]),
    stopRuns: async () => ({ stopped: [], gone: [], failed: [] }),
    store: holisStore(data, (level, _message, detail) => logged.push({ level, detail })),
    provider: async () => 'claude',
    vaultRun: async () => ({ holiCommands: true, beyondRules: 'asks', reports: 'command' }),
    launch: async () => ({ ok: true, sessionId: 'job1' }),
    emit: () => {},
    needsYou: () => {},
  })
})

afterEach(async () => {
  await holis.stop()
  await Promise.all([root, data].map((dir) => rm(dir, { recursive: true, force: true })))
})

const approve = async (): Promise<void> => {
  const [proposal] = await holis.list(vault())
  await holis.approve(vault(), 'proposal', proposal!.fingerprint!)
}

it('keeps the approvals a damaged file held when the next approval is written', async () => {
  const damaged = JSON.stringify(OTHER_VAULT).slice(0, -2)
  await writeFile(file, damaged)

  expect((await holis.list(vault()))[0]!.status).toBe('new')
  await approve()

  expect((await holis.list(vault()))[0]!.status).toBe('approved')
  const [aside] = (await readdir(data)).filter((name) => name !== 'holis.json')
  expect(await readFile(join(data, aside!), 'utf8')).toBe(damaged)
  expect(logged).toEqual([{ level: 'warn', detail: join(data, aside!) }])
})

it('keeps every vault approved in the file as this build writes it', async () => {
  await writeFile(file, JSON.stringify(OTHER_VAULT))

  await approve()

  expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject(OTHER_VAULT)
  expect(logged).toEqual([])
})

it('approves nothing over a file written by a newer Holi', async () => {
  const newer = JSON.stringify({ version: 2, vaults: OTHER_VAULT })
  await writeFile(file, newer)

  await expect(holis.list(vault())).rejects.toMatchObject({ code: 'UNAVAILABLE' })

  expect(await readFile(file, 'utf8')).toBe(newer)
  expect(logged).toEqual([])
})

it('says it cannot when a damaged file cannot be set aside', async () => {
  await writeFile(file, '{')
  await chmod(data, 0o555)
  try {
    await expect(holis.list(vault())).rejects.toMatchObject({ code: 'UNAVAILABLE' })
    expect(await readFile(file, 'utf8')).toBe('{')
  } finally {
    await chmod(data, 0o755)
  }
})

it('removes no Holi while its approvals cannot be read', async () => {
  await writeFile(file, JSON.stringify({ version: 2, vaults: OTHER_VAULT }))

  await expect(holis.remove(vault(), 'proposal', false)).rejects.toMatchObject({
    code: 'UNAVAILABLE',
  })

  expect((await stat(join(root, '.holi/holis/proposal/holi.yaml'))).isFile()).toBe(true)
})
