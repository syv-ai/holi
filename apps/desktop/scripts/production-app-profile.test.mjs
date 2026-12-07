import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, test } from 'node:test'
import { prepareProductionAppProfile } from './production-app-profile.mjs'

const exec = promisify(execFile)
const roots = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'holi-production-profile-'))
  roots.push(root)
  const calls = []
  const result = await prepareProductionAppProfile({
    root,
    run: async (command, args, options) => {
      calls.push({ command, args, options })
      return exec(command, args, options)
    },
  })
  return { root, calls, result }
}

test('creates two local managed clones and deterministic signed-in fixture data', async () => {
  const { root, result, calls } = await fixture()
  assert.deepEqual(
    result.vaults.map(({ remote }) => remote),
    ['holi-production/alpha', 'holi-production/beta'],
  )
  for (const vault of result.vaults) {
    const { stdout } = await exec('git', ['-C', vault.clone, 'remote', 'get-url', 'origin'])
    assert.equal(stdout.trim(), vault.origin)
    const { stdout: author } = await exec('git', [
      '-C',
      vault.clone,
      'log',
      '-1',
      '--format=%an <%ae>',
    ])
    assert.equal(author.trim(), 'Holi Production Fixture <fixture@holi.invalid>')
  }
  assert.equal(calls.length, 10)
  const data = JSON.parse(await readFile(join(result.profile, 'vaults.json'), 'utf8'))
  assert.deepEqual(
    data.map(({ name }) => name),
    ['alpha', 'beta'],
  )
  assert.ok(data.every(({ lastOpenedAt }) => lastOpenedAt === new Date(0).toISOString()))
  const harnesses = JSON.parse(await readFile(join(result.profile, 'agent-harnesses.json'), 'utf8'))
  assert.deepEqual(
    harnesses.harnesses.map(({ id }) => id),
    ['claude', 'codex', 'pi'],
  )
  assert.ok(
    harnesses.harnesses.every(
      ({ command }) => isAbsolute(command.bin) && command.bin.startsWith(join(root, 'missing')),
    ),
  )
  for (const { command } of harnesses.harnesses)
    await assert.rejects(readFile(command.bin), { code: 'ENOENT' })
})

test('isolates inherited provider and Git settings for every process', async () => {
  const { result, calls } = await fixture()
  for (const { options } of calls) {
    assert.equal(options.env.HOME, join(roots[0], 'home'))
    assert.equal(options.env.GIT_CONFIG_NOSYSTEM, '1')
    assert.equal(options.env.GIT_TERMINAL_PROMPT, '0')
    assert.equal(options.env.ANTHROPIC_API_KEY, undefined)
    assert.equal(options.env.CODEX_HOME, undefined)
    assert.equal(options.env.PI_CODING_AGENT_DIR, undefined)
  }
  const clone = result.vaults[0].clone
  const { stdout } = await exec('git', ['-C', clone, 'status', '--porcelain'], {
    env: result.env,
  })
  assert.equal(stdout, '')
  await exec('git', ['-C', clone, 'commit', '--allow-empty', '-m', 'Runtime fixture'], {
    env: result.env,
  })
  const { stdout: runtimeAuthor } = await exec(
    'git',
    ['-C', clone, 'log', '-1', '--format=%an <%ae>'],
    {
      env: result.env,
    },
  )
  assert.equal(runtimeAuthor.trim(), 'Holi Production Fixture <fixture@holi.invalid>')
})

test('rejects nonempty and symlink roots before invoking processes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'holi-profile-root-'))
  roots.push(root)
  await writeFile(join(root, 'owned'), 'x')
  await assert.rejects(
    prepareProductionAppProfile({ root, run: async () => assert.fail('must not run') }),
    /empty/,
  )
})

test('propagates executor failures', async () => {
  const root = await mkdtemp(join(tmpdir(), 'holi-profile-failure-'))
  roots.push(root)
  const expected = new Error('git unavailable')
  await assert.rejects(
    prepareProductionAppProfile({
      root,
      run: async () => {
        throw expected
      },
    }),
    expected,
  )
})
