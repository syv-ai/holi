import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { inspectProfile } from '../main/cli'
import { parseAccount, parseVersion, validProfile } from '../shared/cli'

const originalPath = process.env.PATH
const originalProton = process.env.PROTON_PROFILE
const directories: string[] = []

afterEach(async () => {
  process.env.PATH = originalPath
  if (originalProton === undefined) delete process.env.PROTON_PROFILE
  else process.env.PROTON_PROFILE = originalProton
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  )
})

async function installCli(body: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'holi-proton-'))
  directories.push(directory)
  const binary = join(directory, 'proton-cli')
  await writeFile(binary, `#!/bin/sh\n${body}\n`)
  await chmod(binary, 0o700)
  process.env.PATH = `${directory}${delimiter}${originalPath ?? ''}`
  return directory
}

const account = JSON.stringify({
  profile: 'work',
  session: 'valid',
  unlocked: true,
  id: 'user-id',
  email: 'person@example.test',
  username: 'person',
})

describe('Proton CLI adapter', () => {
  it('uses the discovered binary for the approved version and account read', async () => {
    await installCli(`
if [ "$1" = "--version" ]; then echo 'proton version 5.11.0'; exit; fi
[ "$PROTON_PROFILE" = "" ] || exit 9
[ "$6" = "work" ] || exit 8
printf '%s' '${account}'
`)
    process.env.PROTON_PROFILE = 'hostile'
    await expect(inspectProfile('work')).resolves.toMatchObject({
      profile: 'work',
      id: 'user-id',
      email: 'person@example.test',
    })
  })

  it('rejects hostile profile values before starting a process', async () => {
    const directory = await installCli('touch "$1"')
    const marker = join(directory, 'started')
    await expect(inspectProfile(marker)).rejects.toThrow('valid Proton profile')
    await expect(inspectProfile('--help')).rejects.toThrow('valid Proton profile')
    await expect(readFile(marker, 'utf8')).rejects.toThrow()
  })

  it('refuses an incompatible version before requesting account data', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'holi-proton-version-'))
    directories.push(directory)
    const marker = join(directory, 'account-read')
    const binary = join(directory, 'proton-cli')
    await writeFile(
      binary,
      `#!/bin/sh\nif [ "$1" = "--version" ]; then echo 'proton version 5.12.0'; exit; fi\ntouch '${marker}'\n`,
    )
    await chmod(binary, 0o700)
    process.env.PATH = `${directory}${delimiter}${originalPath ?? ''}`
    await expect(inspectProfile('work')).rejects.toThrow('Install proton-cli 5.11.0')
    await expect(readFile(marker, 'utf8')).rejects.toThrow()
  })

  it('keeps malformed output and signed-out errors recoverable and redacted', async () => {
    await installCli(`
if [ "$1" = "--version" ]; then echo 'proton version 5.11.0'; exit; fi
echo 'secret-token' >&2
printf '{broken'
`)
    const failure = await inspectProfile('work').catch((reason: unknown) => reason)
    expect(failure).toBeInstanceOf(Error)
    expect((failure as Error).message).toContain('invalid or locked')
    expect((failure as Error).message).not.toContain('secret-token')
    expect(parseAccount('{broken', 'work')).toBeNull()
    expect(
      parseAccount(
        JSON.stringify({
          profile: 'work',
          session: 'valid',
          unlocked: true,
          id: 'user-id',
          email: 'x'.repeat(321),
        }),
        'work',
      ),
    ).toBeNull()
  })

  it('kills an in-flight child on disable and does not start another command', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'holi-proton-'))
    directories.push(directory)
    const log = join(directory, 'calls')
    const binary = join(directory, 'proton-cli')
    await writeFile(
      binary,
      `#!/bin/sh\necho "$1" >> '${log}'\nif [ "$1" = "--version" ]; then echo 'proton version 5.11.0'; exit; fi\nexec sleep 10\n`,
    )
    await chmod(binary, 0o700)
    process.env.PATH = `${directory}${delimiter}${originalPath ?? ''}`
    const controller = new AbortController()
    const pending = inspectProfile('work', controller.signal)
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        if ((await readFile(log, 'utf8')).includes('--no-log')) break
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    controller.abort()
    await expect(pending).rejects.toThrow('cancelled')
    expect((await readFile(log, 'utf8')).trim().split('\n')).toEqual(['--version', '--no-log'])
  })

  it('cancels before starting and validates versions and profile names', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(inspectProfile('work', controller.signal)).rejects.toThrow('cancelled')
    expect(parseVersion('proton version 5.11.0')).toBe('5.11.0')
    expect(validProfile('work-1')).toBe(true)
    expect(validProfile('../other')).toBe(false)
  })
})
