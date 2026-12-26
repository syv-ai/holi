import { existsSync } from 'node:fs'
import { readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { claudeDoctor } from '../main/claude/doctor'
import { LOCAL_SETTINGS, SETTINGS } from '../main/claude/settings'
import type { RunProbe } from '../main/run-probe'

afterEach(() => vi.unstubAllEnvs())

const TEXT = '{"attribution":false}'

function doctorSaying(about: (file: string) => string[], version = () => '1') {
  const folders: string[] = []
  const envs: NodeJS.ProcessEnv[] = []
  const run = vi.fn<RunProbe>(async (_bin, [command], { cwd, env }) => {
    if (command === '--version') return version()
    folders.push(cwd!)
    envs.push(env)
    const real = await realpath(cwd!)
    const lines: string[] = []
    for (const file of [SETTINGS, LOCAL_SETTINGS]) {
      const own = (await readFile(join(cwd!, file), 'utf8')) === TEXT
      for (const line of own ? about(file) : ['permissions.ask: Expected array'])
        lines.push(`- ${join(real, file)} › ${line}`)
    }
    return ['Invalid settings', ...lines, ''].join('\n')
  })
  const accepts = claudeDoctor({ resolveBin: () => '/bin/claude', nodeDir: () => '/node', run })
  return { accepts, run, folders, envs }
}

it.each([
  ['nothing', [], true],
  ['one entry it leaves out', ['permissions.allow: Invalid rule "x" was skipped: malformed'], true],
  ['a wrong value', ['sandbox.enabled: Expected boolean, but received string'], false],
  [
    'both',
    ['teammateMode: This value is ignored', 'tui: Invalid value. Expected one of: "a"'],
    false,
  ],
  [
    'a hook that takes the file with it',
    ['hooks.PreToolUse.0: not applied until the entry is fixed or removed.'],
    false,
  ],
])('Claude Code names %s in the file', async (_name, lines, accepted) => {
  for (const file of [SETTINGS, LOCAL_SETTINGS])
    expect(await doctorSaying(() => lines).accepts(file, TEXT)).toBe(accepted)
})

it('an answer is kept for the same text and version, and asked for again after either changes', async () => {
  let version = '1'
  const { accepts, folders } = doctorSaying(
    () => [],
    () => version,
  )
  await Promise.all([accepts(SETTINGS, TEXT), accepts(SETTINGS, TEXT)])
  await accepts(SETTINGS, TEXT)
  expect(folders).toHaveLength(1)
  await accepts(LOCAL_SETTINGS, TEXT)
  version = '2'
  await accepts(SETTINGS, TEXT)
  expect(folders).toHaveLength(3)
})

it('no answer, or one it cannot read, does not accept and is not kept', async () => {
  const { accepts, run } = doctorSaying(() => [])
  const answering = run.getMockImplementation()!
  let doctor: RunProbe = async () => 'All good'
  run.mockImplementation((bin, args, opts) =>
    args[0] === 'doctor' ? doctor(bin, args, opts) : answering(bin, args, opts),
  )
  expect(await accepts(SETTINGS, TEXT)).toBe(false)
  doctor = async () => {
    throw new Error('timed out')
  }
  await expect(accepts(SETTINGS, TEXT)).rejects.toThrow()
  doctor = answering
  expect(await accepts(SETTINGS, TEXT)).toBe(true)
})

it('runs in a folder of its own that is gone afterwards, with nothing of the session', async () => {
  vi.stubEnv('ANTHROPIC_API_KEY', 'secret')
  const { accepts, folders, envs } = doctorSaying(() => [])
  await accepts(SETTINGS, TEXT)
  expect(folders.filter(existsSync)).toEqual([])
  expect(Object.values(envs[0]!)).not.toContain('secret')
  expect(envs[0]!.PATH).toBe('/node')
})
