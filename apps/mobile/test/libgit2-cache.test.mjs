import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { expect, test } from 'vitest'

const sourceScript = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../scripts/build-libgit2-ios.mjs',
)
const digest = (value) => createHash('sha256').update(value).digest('hex')

async function executable(path, content) {
  await writeFile(path, `#!/bin/sh\n${content}\n`)
  await chmod(path, 0o755)
}

function runBuilder(script, args, environment) {
  return spawnSync(process.execPath, [script, ...args], {
    encoding: 'utf8',
    env: environment,
  })
}

test('the CLI reuses only a completed simulator install and rematerializes app resources', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'holi-libgit2-cache-'))
  try {
    const mobile = join(temporary, 'mobile')
    const script = join(mobile, 'scripts/build-libgit2-ios.mjs')
    const commands = join(temporary, 'bin')
    const install = join(mobile, '.native-deps/libgit2-1.9.7-iphonesimulator/install')
    await mkdir(dirname(script), { recursive: true })
    await mkdir(commands, { recursive: true })
    await writeFile(script, await readFile(sourceScript))
    await executable(join(commands, 'xcrun'), 'echo /fake/ios-sdk')
    await executable(join(commands, 'xcodebuild'), 'echo "Xcode 26.2"; echo "Build version 17C52"')
    await executable(join(commands, 'cmake'), 'echo "cmake version 4.0.0"')
    const env = {
      ...process.env,
      PATH: `${commands}:${process.env.PATH}`,
      HOLI_IOS_SDK: 'iphonesimulator',
    }
    const keyResult = runBuilder(script, ['--cache-key'], env)
    expect(keyResult.status).toBe(0)
    const identityHash = keyResult.stdout.trim().split('-').at(-1)

    const contents = new Map([
      ['lib/libgit2.a', 'simulator library'],
      ['include/git2.h', 'public header'],
      ['COPYING', 'libgit2 license'],
      ['SOURCE.txt', 'pinned source provenance'],
    ])
    const files = []
    for (const [path, content] of contents) {
      const target = join(install, path)
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, content)
      files.push({ path, sha256: digest(content) })
    }
    files.sort((left, right) => left.path.localeCompare(right.path))
    await writeFile(
      join(install, '.holi-cache-receipt.json'),
      JSON.stringify({ identityHash, files }),
    )

    const reused = runBuilder(script, [], env)
    expect(reused.status).toBe(0)
    expect(reused.stdout).toContain('Reused validated libgit2 simulator install')
    for (const [source, destination] of [
      ['lib/libgit2.a', 'libgit2.a'],
      ['include/git2.h', 'include/git2.h'],
      ['COPYING', 'COPYING.txt'],
      ['SOURCE.txt', 'SOURCE.txt'],
    ])
      expect(await readFile(join(mobile, 'App_Resources/iOS/libgit2', destination), 'utf8')).toBe(
        contents.get(source),
      )
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
})
