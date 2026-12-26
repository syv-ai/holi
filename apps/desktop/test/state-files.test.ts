import { execFile } from 'node:child_process'
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BRIDGE_ENV_FILE, createBridgeEnv, shellReadBridgeEnv } from '../src/main/bridge/env-file'
import { appendHookLog, HOOKS_LOG_FILE, readHookLog } from '../src/main/vault/hooks/log'
import { HELD_BACK_FILE, writeHeldBackFile } from '../src/main/vault/large-files'
import { OUT_DIR, writeOut } from '../src/main/vault/out-files'
import { CONTEXT_FILE, ContextSnapshot } from '../src/plugins/agent/main/host/context-snapshot'
import { appendWorkLog, WORK_LOG_DIR, workLogPath } from '../src/plugins/agent/main/inbox/work-log'
import { sweepAgentMemory } from '../src/plugins/agent/main/memory/sweep'

const AT = new Date(2026, 8, 9, 10, 0)
const REMOTE = 'ada/vault'

let base: string
let root: string
let elsewhere: string
let errors: ReturnType<typeof vi.spyOn>

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'holi-state-'))
  root = join(base, 'vault')
  elsewhere = join(base, 'elsewhere')
  await mkdir(root)
  await mkdir(elsewhere)
  errors = vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(async () => {
  errors.mockRestore()
  await rm(base, { recursive: true, force: true })
})

const writers: Array<[string, string, () => Promise<unknown>]> = [
  [
    'the bridge file',
    BRIDGE_ENV_FILE,
    async () => {
      const env = createBridgeEnv()
      env.contribute(REMOTE, { HOLI_BRIDGE_PORT: '1' })
      await env.attach(REMOTE, root)
      await env.detach(REMOTE)
      await env.attach(REMOTE, root)
    },
  ],
  [
    'the held-back list',
    HELD_BACK_FILE,
    async () => {
      await writeHeldBackFile(root, [])
      await writeHeldBackFile(root, [{ path: 'a.bin', bytes: 2, limit: 1 }])
    },
  ],
  ['the hook log', HOOKS_LOG_FILE, () => appendHookLog(root, ['a note'])],
  [
    'the focused note',
    CONTEXT_FILE,
    async () => {
      const snapshot = new ContextSnapshot({ workRoot: root })
      await snapshot.flush()
      await snapshot.stop()
    },
  ],
  ['the work log', workLogPath(AT), () => appendWorkLog(root, AT, 'a line')],
]

const untouched = async (folder: string, name: string): Promise<void> => {
  expect(await readdir(folder)).toEqual([name])
  expect(await readFile(join(folder, name), 'utf8')).toBe('kept')
}

describe.skipIf(process.platform === 'win32')('a link among the machine files', () => {
  it.each(writers)('%s is written when there is none', async (_name, file, write) => {
    await write()
    expect((await lstat(join(root, file))).isFile()).toBe(true)
    expect(errors).not.toHaveBeenCalled()
  })

  it.each(writers)('%s leaves a linked file as it is', async (_name, file, write) => {
    await writeFile(join(elsewhere, 'target'), 'kept')
    await mkdir(dirname(join(root, file)), { recursive: true })
    await symlink(join(elsewhere, 'target'), join(root, file))
    await write()
    await write()
    await untouched(elsewhere, 'target')
    expect((await lstat(join(root, file))).isSymbolicLink()).toBe(true)
    expect(await readdir(dirname(join(root, file)))).toHaveLength(1)
    expect(errors).toHaveBeenCalledTimes(1)
  })

  it.each(['.holi', '.holi/state'])('writes nothing below a linked %s', async (folder) => {
    await mkdir(dirname(join(root, folder)), { recursive: true })
    await symlink(elsewhere, join(root, folder))
    await writeFile(join(elsewhere, 'target'), 'kept')
    for (const [, , write] of writers) await write()
    await expect(writeOut(root, 'text', { ext: 'txt' })).rejects.toThrow(OUT_DIR)
    await untouched(elsewhere, 'target')
    expect(errors).toHaveBeenCalledTimes(1)
  })

  it('reads a linked file as absent', async () => {
    await mkdir(join(root, '.holi/state'), { recursive: true })
    await writeFile(join(elsewhere, 'target'), 'kept')
    await symlink(join(elsewhere, 'target'), join(root, HOOKS_LOG_FILE))
    expect(await readHookLog(root)).toBe('')
  })

  it.each([undefined, BRIDGE_ENV_FILE, dirname(BRIDGE_ENV_FILE), '.holi'])(
    "Holi's own scripts read the bridge file only where it is not linked (%s)",
    async (linked) => {
      const file = join(root, BRIDGE_ENV_FILE)
      await mkdir(dirname(file), { recursive: true })
      await writeFile(join(root, '.holi/vault'), '')
      await writeFile(file, 'HOLI_BRIDGE_PORT=1234\n')
      if (linked !== undefined) {
        await rename(join(root, linked), join(elsewhere, 'moved'))
        await symlink(join(elsewhere, 'moved'), join(root, linked))
      }
      const read = [
        ...shellReadBridgeEnv(['HOLI_BRIDGE_PORT'], { refuseLinks: true }),
        'printf %s "$HOLI_BRIDGE_PORT"',
      ]
      const { stdout } = await promisify(execFile)('/bin/sh', ['-c', read.join('\n')], {
        cwd: root,
      })
      expect(stdout).toBe(linked === undefined ? '1234' : '')
    },
  )

  it('sweeps no work log in a linked folder', async () => {
    await mkdir(join(elsewhere, 'log'))
    const old = join(elsewhere, 'log', '2020-01-01.local.md')
    await writeFile(old, 'kept')
    await mkdir(join(root, '.holi'))
    await symlink(elsewhere, join(root, dirname(WORK_LOG_DIR)))
    expect(await sweepAgentMemory(root, AT)).toEqual([])
    expect(await readFile(old, 'utf8')).toBe('kept')
  })
})
