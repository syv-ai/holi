import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SETTINGS_FILE, SETTINGS_LOCAL_FILE, VAULT_SETTING_DEFAULTS } from '@holi/shared'
import { DefaultAgentUnknownError, readDefaultAgent } from '../src/main/vault/default-agent'

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'holi-default-agent-'))
  await mkdir(dirname(join(root, SETTINGS_FILE)), { recursive: true })
})

afterEach(() => rm(root, { recursive: true, force: true }))

const BROKEN = 'agentProvider: codex\n- broken: [\n'

async function answer(app: string | null, local: string | null) {
  for (const [file, text] of [
    [SETTINGS_FILE, app],
    [SETTINGS_LOCAL_FILE, local],
  ] as const) {
    if (text !== null) await writeFile(join(root, file), text)
  }
  return readDefaultAgent(root).catch((error: unknown) => error)
}

describe("this machine's default agent", () => {
  it.each([
    ['no file', null, null, VAULT_SETTING_DEFAULTS.agentProvider],
    ['files that do not name one', '# none\n', '', VAULT_SETTING_DEFAULTS.agentProvider],
    ["this machine's choice", 'agentProvider: pi', 'agentProvider: codex', 'codex'],
    ["the vault's choice", 'agentProvider: pi', 'editorFont: mono', 'pi'],
    ['a blank value, which names none', 'agentProvider: pi', 'agentProvider:', 'pi'],
    ["this machine's choice over a broken vault file", BROKEN, 'agentProvider: codex', 'codex'],
    ['an agent this machine may not have', null, 'agentProvider: gone', 'gone'],
  ])('is read from %s', async (_what, app, local, agent) => {
    expect(await answer(app, local)).toBe(agent)
  })

  it.each([
    ["this machine's file does not parse", 'agentProvider: pi', BROKEN, SETTINGS_LOCAL_FILE],
    ["this machine's file names no agent id", null, 'agentProvider: [codex]', SETTINGS_LOCAL_FILE],
    ["the vault's file does not parse and nothing overrides it", BROKEN, null, SETTINGS_FILE],
  ])('is unknown, naming the file, when %s', async (_what, app, local, file) => {
    const error = await answer(app, local)
    expect(error).toBeInstanceOf(DefaultAgentUnknownError)
    expect((error as Error).message).toContain(file)
  })

  it('uses the local agent choice after a brief zero-byte save window', async () => {
    await writeFile(join(root, SETTINGS_LOCAL_FILE), '')
    const save = new Promise<void>((resolve) => {
      setTimeout(async () => {
        await writeFile(join(root, SETTINGS_LOCAL_FILE), 'agentProvider: codex')
        resolve()
      }, 5)
    })

    expect(await readDefaultAgent(root)).toBe('codex')
    await save
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'is unknown when the file may not be opened',
    async () => {
      await writeFile(join(root, SETTINGS_LOCAL_FILE), 'agentProvider: codex')
      await chmod(join(root, SETTINGS_LOCAL_FILE), 0o000)
      await expect(readDefaultAgent(root)).rejects.toBeInstanceOf(DefaultAgentUnknownError)
    },
  )
})
