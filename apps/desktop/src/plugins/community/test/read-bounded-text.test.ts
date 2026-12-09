import { mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readBoundedRegularText } from '../main/fetch'

const roots: string[] = []

async function tempRoot() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'holi-bounded-text-')))
  roots.push(root)
  return root
}

/**
 * A file symlink, or null where this machine may not create one (Windows without the right).
 * CI's Windows runner is an administrator and may, so there a refusal fails the test instead.
 */
async function fileLink(target: string, path: string): Promise<string | null> {
  try {
    await symlink(target, path, 'file')
    return path
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EPERM' && !process.env.CI) return null
    throw error
  }
}

afterEach(async () =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
)

describe('readBoundedRegularText', () => {
  it('reads a regular file and reports a missing one as absent', async () => {
    const root = await tempRoot()
    await writeFile(join(root, 'pin.json'), '{"id":"demo"}\n')
    await expect(readBoundedRegularText(join(root, 'pin.json'), 'plugin pin')).resolves.toBe(
      '{"id":"demo"}\n',
    )
    await expect(readBoundedRegularText(join(root, 'absent.json'), 'plugin pin')).rejects.toThrow(
      expect.objectContaining({ code: 'ENOENT' }),
    )
  })

  it('never reads through a symlink, on every platform', async (context) => {
    const root = await tempRoot()
    const outside = join(root, 'outside.txt')
    await writeFile(outside, 'outside contents\n')
    const link = await fileLink(outside, join(root, '.gitignore'))
    if (link === null) return context.skip('this machine may not create symlinks')
    // POSIX refuses at open (O_NOFOLLOW: ELOOP); Windows has no O_NOFOLLOW and refuses before it.
    await expect(readBoundedRegularText(link, '.gitignore')).rejects.toThrow(
      process.platform === 'win32' ? '.gitignore is not a bounded regular file' : /ELOOP/,
    )
  })
})
