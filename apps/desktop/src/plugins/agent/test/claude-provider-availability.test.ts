import { access, mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join, relative } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { claudeProvider } from '../main/claude'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

it.each([
  { availability: 'unavailable', installed: false },
  { availability: 'available', installed: true },
])(
  'provisions shared config with Claude $availability and trusts only when available',
  async ({ installed }) => {
    const root = await mkdtemp(join(tmpdir(), 'holi-claude-availability-'))
    roots.push(root)
    const userData = join(root, 'profile')
    const vault = join(root, 'vault')
    await mkdir(vault)
    const holiBin = join(root, 'bin', 'holi')
    const provider = claudeProvider({
      userData,
      holiBin: () => holiBin,
      systemPrefersDark: () => true,
      resolveBin: () => (installed ? join(root, 'bin', 'claude') : null),
    })
    const config = await provider.configure({ remote: 'owner/repo', root: vault })
    expect(config).not.toBeNull()
    const configDir = config!.dir
    expect(relative(userData, configDir)).not.toMatch(/^\.\./)
    const settings = JSON.parse(await readFile(join(configDir, 'settings.json'), 'utf8'))
    expect(settings).toMatchObject({
      disableClaudeAiConnectors: true,
      theme: 'dark',
      env: { HOLI_BIN: holiBin },
    })
    expect(settings.env.PATH.split(delimiter)[0]).toBe(join(root, 'bin'))
    const statePath = join(configDir, '.claude.json')
    if (installed) {
      const workspace = (await realpath(vault)).normalize('NFC').replaceAll('\\', '/')
      const state = JSON.parse(await readFile(statePath, 'utf8'))
      expect(state.projects[workspace].hasTrustDialogAccepted).toBe(true)
    } else {
      await expect(access(statePath)).rejects.toMatchObject({ code: 'ENOENT' })
    }
  },
)
