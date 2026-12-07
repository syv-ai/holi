import { access, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { claudeProvider } from '../main/claude'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

it('does not configure or trust a vault when Claude is unavailable', async () => {
  const root = await mkdtemp(join(tmpdir(), 'holi-claude-availability-'))
  roots.push(root)
  const userData = join(root, 'profile')
  const provider = claudeProvider({
    userData,
    holiBin: () => join(root, 'bin', 'holi'),
    systemPrefersDark: () => false,
    resolveBin: () => null,
  })
  expect(
    await provider.configure({ remote: 'owner/repo', root: join(root, 'missing-vault') }),
  ).toBeNull()
  await expect(access(userData)).rejects.toMatchObject({ code: 'ENOENT' })
})
