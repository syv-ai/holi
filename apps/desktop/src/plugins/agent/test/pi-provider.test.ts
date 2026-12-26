import { describe, expect, it } from 'vitest'
import { NOT_INSTALLED, piProvider } from '../main/pi'
import { bindAgentBinEnv } from '../main/claude/cli'
import { withPreset } from '../main/harness/registry'
import type { Harness } from '../main/harness/record'
import { buildPiEnv } from '../main/pi/env'
import { JOB_ENV } from '../../../main/plugin-api'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { SCRATCHPAD_GUIDANCE } from '../shared/scratchpad-guidance'

const TARGET = { root: '/vault', configDir: '/home/ada/.pi', binDir: '/holi/bin' }

describe('the Pi provider', () => {
  it('admits only a native session header under the command-selected Pi directory', async () => {
    const root = await mkdtemp(join(tmpdir(), 'holi-pi-history-'))
    try {
      const config = join(root, 'effective-config')
      const cwd = join(root, 'vault')
      const id = '123e4567-e89b-42d3-a456-426614174000'
      const encodedCwd = '--' + cwd.replace(/^[/\\]/, '').replace(/[/\\:]/g, '-') + '--'
      const defaultDir = join(config, 'sessions', encodedCwd)
      await mkdir(defaultDir, { recursive: true })
      await writeFile(
        join(defaultDir, `${id}.jsonl`),
        `${JSON.stringify({ type: 'session', id, cwd })}\n`,
      )
      const provider = piProvider({ resolveBin: () => '/pi' })
      const command = provider.terminal(TARGET, { resume: id })!
      command.env.PI_CODING_AGENT_DIR = config
      expect(await provider.canResume?.(command, cwd, id)).toBe(true)
      await mkdir(join(defaultDir, 'archive'))
      await writeFile(
        join(defaultDir, 'archive', 'nested.jsonl'),
        JSON.stringify({ type: 'session', id, cwd }) + '\n',
      )
      expect(await provider.canResume?.(command, cwd, id)).toBe(true)
      expect(await provider.canResume?.(command, cwd, `${id.slice(0, -1)}1`)).toBe(false)
      expect(await provider.canResume?.(command, `${cwd}-other`, id)).toBe(false)
      await writeFile(
        join(defaultDir, `${id}.jsonl`),
        `${JSON.stringify({ type: 'session', id, cwd })}\n${JSON.stringify({ type: 'message', content: 'synthetic'.repeat(200000) })}\n`,
      )
      expect(await provider.canResume?.(command, cwd, id)).toBe(true)
      const customDir = join(root, 'custom-sessions')
      await mkdir(customDir, { recursive: true })
      await writeFile(
        join(customDir, `${id}.jsonl`),
        `${JSON.stringify({ type: 'session', id, cwd })}\n`,
      )
      command.args.unshift('--session-dir', customDir)
      expect(await provider.canResume?.(command, cwd, id)).toBe(true)
      expect(await provider.canResume?.(command, `${cwd}-other`, id)).toBe(false)
      const missingId = '123e4567-e89b-42d3-a456-426614174001'
      const missingCommand = provider.terminal(TARGET, { resume: missingId })!
      missingCommand.env = command.env
      missingCommand.args.unshift('--session-dir', customDir)
      expect(await provider.canResume?.(missingCommand, cwd, missingId)).toBe(false)
      await rm(join(customDir, `${id}.jsonl`))
      command.env.PI_CODING_AGENT_DIR = config
      expect(await provider.canResume?.(command, cwd, id)).toBe(false)
      command.args = ['--', '--session-id', id]
      expect(await provider.canResume?.(command, cwd, id)).toBe(false)
      const nativeDefault = join(root, '.pi', 'agent', 'sessions', encodedCwd)
      await mkdir(nativeDefault, { recursive: true })
      await writeFile(
        join(nativeDefault, `${id}.jsonl`),
        `${JSON.stringify({ type: 'session', id, cwd })}\n`,
      )
      command.args = provider.terminal(TARGET, { resume: id })!.args
      command.env.PI_CODING_AGENT_DIR = join(root, '.pi', 'agent')
      command.env.HOME = root
      command.env.USERPROFILE = root
      expect(await provider.canResume?.(command, cwd, id)).toBe(true)
      command.args.unshift('-n', '--session-dir')
      expect(await provider.canResume?.(command, cwd, id)).toBe(true)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
  it('uses the native session directory precedence without falling back to unused history', async () => {
    const root = await mkdtemp(join(tmpdir(), 'holi-pi-storage-'))
    try {
      const config = join(root, 'config')
      const cwd = join(root, 'vault')
      const globalDir = join(root, 'global sessions')
      const projectDir = join(root, 'project-sessions')
      const emptyDir = join(root, 'empty-sessions')
      const id = '123e4567-e89b-42d3-a456-426614174000'
      for (const directory of [config, join(cwd, '.pi'), globalDir, projectDir, emptyDir])
        await mkdir(directory, { recursive: true })
      const header = JSON.stringify({ type: 'session', id, cwd }) + '\n'
      await writeFile(join(globalDir, 'history.jsonl'), header)
      await writeFile(
        join(config, 'settings.json'),
        '\uFEFF' + JSON.stringify({ sessionDir: globalDir }),
      )
      const provider = piProvider({ resolveBin: () => '/pi' })
      const command = provider.terminal({ ...TARGET, root: cwd }, { resume: id })!
      command.env = { HOME: root, USERPROFILE: root, PI_CODING_AGENT_DIR: config }
      expect(await provider.canResume?.(command, cwd, id)).toBe(true)
      await writeFile(join(cwd, '.pi', 'settings.json'), JSON.stringify({ sessionDir: projectDir }))
      expect(await provider.canResume?.(command, cwd, id)).toBe(false)
      await writeFile(join(projectDir, 'history.jsonl'), header)
      expect(await provider.canResume?.(command, cwd, id)).toBe(true)
      command.env.PI_CODING_AGENT_SESSION_DIR = pathToFileURL(globalDir).href
      expect(await provider.canResume?.(command, cwd, id)).toBe(true)
      command.env.PI_CODING_AGENT_SESSION_DIR =
        process.platform === 'win32' ? '~\\global sessions' : '~/global sessions'
      expect(await provider.canResume?.(command, cwd, id)).toBe(true)
      command.env.PI_CODING_AGENT_SESSION_DIR = emptyDir
      expect(await provider.canResume?.(command, cwd, id)).toBe(false)
      command.args.unshift('--session-dir', globalDir)
      expect(await provider.canResume?.(command, cwd, id)).toBe(true)
      command.args = provider.terminal(TARGET, { resume: id })!.args
      delete command.env.PI_CODING_AGENT_SESSION_DIR
      await writeFile(
        join(config, 'settings.json'),
        JSON.stringify({ sessionDir: globalDir }) + ' '.repeat(70000),
      )
      expect(await provider.canResume?.(command, cwd, id)).toBe(false)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
  it.each(['-r', '-c'])('refuses a competing native session selector %s', async (selector) => {
    const root = await mkdtemp(join(tmpdir(), 'holi-pi-selector-'))
    try {
      const config = join(root, 'config')
      const cwd = join(root, 'vault')
      const id = '123e4567-e89b-42d3-a456-426614174000'
      const directory = join(
        config,
        'sessions',
        '--' + cwd.replace(/^[/\\]/, '').replace(/[/\\:]/g, '-') + '--',
      )
      await mkdir(directory, { recursive: true })
      await writeFile(
        join(directory, 'history.jsonl'),
        JSON.stringify({ type: 'session', id, cwd }) + '\n',
      )
      const provider = piProvider({ resolveBin: () => '/pi' })
      const command = provider.terminal({ ...TARGET, root: cwd }, { resume: id })!
      command.env = { HOME: root, USERPROFILE: root, PI_CODING_AGENT_DIR: config }
      expect(await provider.canResume?.(command, cwd, id)).toBe(true)
      command.args.unshift(selector)
      expect(await provider.canResume?.(command, cwd, id)).toBe(false)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
  it('keeps an explicitly assigned background job while dropping the inherited job', () => {
    expect(buildPiEnv({ HOLI_JOB: 'parent' }, { job: 'run' })).toMatchObject({
      HOLI_JOB: 'run',
    })
  })

  it('does not let a Pi preset restore the parent Holi job', () => {
    const pi = piProvider({ resolveBin: () => '/usr/local/bin/pi', env: () => ({}) })
    const preset = {
      id: 'pi',
      label: 'Pi',
      command: { bin: 'pi', args: [] },
      env: { HOLI_JOB: 'ffff0000', holi_job: 'ffff0001' },
    } as Harness
    const command = withPreset(pi, () => preset).terminal(TARGET)
    expect(command?.env).not.toHaveProperty('HOLI_JOB')
  })

  it('drops mixed-case parent job names on Windows when binding the Holi bin', () => {
    const env = bindAgentBinEnv(
      { HOLI_JOB: 'ffff0000', hOlI_jOb: 'ffff0001', PATH: 'C:\\Windows' },
      '/holi/bin',
      'win32',
    )
    expect(env).not.toHaveProperty('HOLI_JOB')
    expect(env).not.toHaveProperty('hOlI_jOb')
  })

  it('preserves preset-native system prompt values and adds guidance before the prompt', () => {
    const pi = piProvider({ resolveBin: () => '/usr/local/bin/pi' })
    const preset = {
      id: 'pi',
      label: 'Pi',
      command: {
        bin: 'pi',
        args: [
          '--append-system-prompt',
          'role.md',
          '--append-system-prompt',
          'Literal role',
          '--system-prompt',
          'Base role',
        ],
      },
      env: {},
    } as Harness
    const command = withPreset(pi, () => preset).terminal(TARGET, { prompt: 'user prompt' })
    expect(command?.args).toEqual([
      '--append-system-prompt',
      'role.md',
      '--append-system-prompt',
      'Literal role',
      '--system-prompt',
      'Base role',
      '--append-system-prompt',
      SCRATCHPAD_GUIDANCE,
      '--',
      'user prompt',
    ])
  })
  it('combines document guidance with the scratchpad in one appended supplement', () => {
    const pi = piProvider({ resolveBin: () => '/usr/local/bin/pi' })
    const command = pi.terminal(TARGET, {
      appendSystemPrompt: 'Focus on notes/Plan.md.',
      prompt: 'Review it',
    })
    expect(command?.args).toEqual([
      '--append-system-prompt',
      `${SCRATCHPAD_GUIDANCE}\n\nFocus on notes/Plan.md.`,
      '--',
      'Review it',
    ])
  })

  it('gives the question to a session outside a fence only', () => {
    const askFirst = { extension: '/holi/ask.mjs', env: { HOLI_ASK_URL: 'http://127.0.0.1/' } }
    const pi = piProvider({ resolveBin: () => '/bin/pi', askFirst: () => askFirst })
    const open = pi.terminal(TARGET, { session: 'p0123456789ab' })!
    expect(open.args.join(' ')).toContain(`--extension ${askFirst.extension}`)
    expect(open.env).toMatchObject(askFirst.env)
    const fence = { dir: '/s', state: '/state' }
    const fenced = pi.terminal(TARGET, { session: 'p0123456789ab', fence })!
    expect(fenced.args).not.toContain('--extension')
    expect(fenced.env).not.toHaveProperty('HOLI_ASK_URL')
  })

  it("points Pi at the vault's own skills directory when it has one", async () => {
    const root = await mkdtemp(join(tmpdir(), 'holi-pi-skills-'))
    try {
      const pi = piProvider({ resolveBin: () => '/usr/local/bin/pi' })
      const target = { ...TARGET, root }
      expect(pi.terminal(target)?.args).not.toContain('--skill')
      await mkdir(join(root, '.claude', 'skills'), { recursive: true })
      expect(pi.terminal(target, { prompt: 'hi' })?.args).toEqual([
        '--skill',
        '.claude/skills',
        '--append-system-prompt',
        SCRATCHPAD_GUIDANCE,
        '--',
        'hi',
      ])
      const id = '123e4567-e89b-42d3-a456-426614174000'
      expect(pi.terminal(target, { resume: id })?.args.slice(0, 4)).toEqual([
        '--session-id',
        id,
        '--skill',
        '.claude/skills',
      ])
      expect(
        pi.terminal(target, { fence: { dir: '/scratch', state: '/state' } })?.args,
      ).not.toContain('--skill')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it("launches stock Pi with the user's environment and no prompt by default", () => {
    const pi = piProvider({ resolveBin: () => '/usr/local/bin/pi' })
    const cmd = pi.terminal(TARGET)
    expect(cmd).toMatchObject({ bin: '/usr/local/bin/pi' })
    expect(cmd?.args).toContain('--append-system-prompt')
    expect(cmd?.args.join('\n')).toContain(SCRATCHPAD_GUIDANCE)
    expect(cmd?.env.PATH).toContain(join('/holi/bin', 'fallback'))
  })

  it('uses Pi’s interactive resume picker and accepts a first prompt', () => {
    const pi = piProvider({ resolveBin: () => '/usr/local/bin/pi' })
    expect(pi.terminal(TARGET, { resume: 'pick' })?.args).toEqual([
      '--resume',
      '--append-system-prompt',
      expect.any(String),
    ])
    const id = '018f1234-5678-7abc-8def-0123456789ab'
    expect(pi.terminal(TARGET, { resume: id })?.args).toEqual([
      '--session-id',
      id,
      '--append-system-prompt',
      SCRATCHPAD_GUIDANCE,
    ])
    expect(pi.terminal(TARGET, { conversation: id })?.args).toEqual([
      '--session-id',
      id,
      '--append-system-prompt',
      SCRATCHPAD_GUIDANCE,
    ])
    expect(
      pi.terminal(TARGET, { fork: id, conversation: '018f1234-5678-7abc-8def-0123456789ac' })?.args,
    ).toEqual([
      '--fork',
      id,
      '--session-id',
      '018f1234-5678-7abc-8def-0123456789ac',
      '--append-system-prompt',
      SCRATCHPAD_GUIDANCE,
    ])
    expect(pi.terminal(TARGET, { resume: 'not-a-session' })?.args).toEqual([
      '--append-system-prompt',
      SCRATCHPAD_GUIDANCE,
    ])
    expect(pi.terminal(TARGET, { prompt: 'Review this vault' })?.args).toEqual([
      '--append-system-prompt',
      SCRATCHPAD_GUIDANCE,
      '--',
      'Review this vault',
    ])
    expect(pi.terminal(TARGET, { prompt: '--help' })?.args.slice(-2)).toEqual(['--', '--help'])
  })

  it('names no job for a session Holi did not start as a run', () => {
    expect(buildPiEnv({ PATH: '/usr/bin', [JOB_ENV]: 'ffff0000' })[JOB_ENV]).toBeUndefined()
    const tab = piProvider({ resolveBin: () => '/pi', env: () => ({ [JOB_ENV]: 'ffff0000' }) })
    expect(tab.terminal(TARGET)?.env[JOB_ENV]).toBeUndefined()
  })

  it('strips inherited Pi session state but preserves user config and Holi PATH', () => {
    const env = buildPiEnv(
      {
        PATH: '/usr/bin',
        PI_CODING_AGENT_DIR: '/home/ada/.pi-custom',
        PI_SESSION_ID: 'parent-session',
        PI_SESSION_FILE: '/tmp/parent.jsonl',
        PI_PROVIDER: 'parent-provider',
        PI_MODEL: 'parent-model',
        PI_REASONING_LEVEL: 'high',
        PI_WORKTREE_SESSION_MANIFEST: '/tmp/parent-manifest.json',
        PI_WORKTREE_BRANCH_CONTINUATION: '1',
        PI_WORKTREE_CLEANUP_CONTINUATION: '1',
        USER_MODEL_CONFIG: 'keep-me',
      },
      { binDir: '/holi/bin' },
    )
    expect(env).toMatchObject({
      PI_CODING_AGENT_DIR: '/home/ada/.pi-custom',
      USER_MODEL_CONFIG: 'keep-me',
    })
    expect(env.PATH).toContain(join('/holi/bin', 'fallback'))
    for (const key of [
      'PI_SESSION_ID',
      'PI_SESSION_FILE',
      'PI_PROVIDER',
      'PI_MODEL',
      'PI_REASONING_LEVEL',
      'PI_WORKTREE_SESSION_MANIFEST',
      'PI_WORKTREE_BRANCH_CONTINUATION',
      'PI_WORKTREE_CLEANUP_CONTINUATION',
    ])
      expect(env[key]).toBeUndefined()
  })

  it('uses the sanitized environment for interactive Pi', () => {
    const previous = process.env.PI_WORKTREE_SESSION_MANIFEST
    process.env.PI_WORKTREE_SESSION_MANIFEST = '/tmp/parent-manifest.json'
    try {
      expect(
        piProvider({ resolveBin: () => '/usr/local/bin/pi' }).terminal(TARGET)?.env,
      ).not.toHaveProperty('PI_WORKTREE_SESSION_MANIFEST')
    } finally {
      if (previous === undefined) delete process.env.PI_WORKTREE_SESSION_MANIFEST
      else process.env.PI_WORKTREE_SESSION_MANIFEST = previous
    }
  })

  it('reports when the stock CLI is unavailable', () => {
    const pi = piProvider({ resolveBin: () => null })
    expect(pi.installed()).toBe(false)
    expect(pi.terminal(TARGET)).toBeNull()
    expect(NOT_INSTALLED).toContain('Pi is not installed')
  })
})
