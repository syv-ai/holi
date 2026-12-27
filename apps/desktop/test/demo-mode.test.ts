import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, describe, expect, it } from 'vitest'
import { enterDemoMode } from '../src/main/demo-mode'

const exec = promisify(execFile)
const dirs: string[] = []
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true })
})

const scratch = () => ({ fetch: (async () => new Response()) as typeof globalThis.fetch })

function fakeApp(isPackaged: boolean) {
  const paths = new Map<string, string>()
  return { isPackaged, setPath: (name: string, path: string) => paths.set(name, path), paths }
}

describe('enterDemoMode', () => {
  it('is ignored by a packaged build', () => {
    const app = fakeApp(true)
    expect(enterDemoMode(app, { HOLI_DEMO_PROFILE: '/tmp/demo' }, scratch())).toBeNull()
    expect(app.paths.size).toBe(0)
  })

  it('accepts a validated bridge port only for an unpackaged demo', () => {
    const app = fakeApp(false)
    expect(
      enterDemoMode(
        app,
        {
          HOLI_DEMO_PROFILE: '/tmp/demo',
          HOLI_DEMO_BRIDGE_PORT: '43127',
        },
        scratch(),
      )?.bridgePort,
    ).toBe(43127)
    expect(() =>
      enterDemoMode(
        fakeApp(false),
        {
          HOLI_DEMO_PROFILE: '/tmp/demo',
          HOLI_DEMO_BRIDGE_PORT: '65536',
        },
        scratch(),
      ),
    ).toThrow(/integer from 1 to 65535/)
    expect(
      enterDemoMode(
        fakeApp(true),
        {
          HOLI_DEMO_PROFILE: '/tmp/demo',
          HOLI_DEMO_BRIDGE_PORT: 'invalid',
        },
        scratch(),
      ),
    ).toBeNull()
  })

  it('forces demo commits to Ada and records external URLs without opening them', async () => {
    const env: NodeJS.ProcessEnv = {
      HOLI_DEMO_PROFILE: '/tmp/demo',
      GIT_AUTHOR_NAME: 'Inherited author',
      GIT_AUTHOR_EMAIL: 'inherited@example.com',
      GIT_COMMITTER_NAME: 'Inherited committer',
      GIT_COMMITTER_EMAIL: 'committer@example.com',
    }
    const demo = enterDemoMode(fakeApp(false), env, scratch())!
    const shell = {
      openExternal: async (_url: string) => {
        throw new Error('opened a browser')
      },
    }
    demo.stubExternal(shell)

    await expect(shell.openExternal('https://accounts.google.com/add')).resolves.toBeUndefined()
    expect(demo.externalUrls()).toEqual(['https://accounts.google.com/add'])
    const repository = await mkdtemp(join(tmpdir(), 'holi-demo-author-'))
    dirs.push(repository)
    await exec('git', ['init', '--quiet'], { cwd: repository })
    await exec('git', ['config', 'commit.gpgsign', 'false'], { cwd: repository })
    await writeFile(join(repository, 'note.md'), 'Ada wrote this.\n')
    await exec('git', ['add', 'note.md'], { cwd: repository })
    await exec('git', ['commit', '--quiet', '-m', 'Ada writes'], {
      cwd: repository,
      env: { ...process.env, ...env },
    })
    const { stdout } = await exec('git', ['log', '-1', '--format=%an <%ae> %cn <%ce>'], {
      cwd: repository,
    })
    expect(stdout.trim()).toBe('Ada Holm <ada@syv.ai> Ada Holm <ada@syv.ai>')
  })

  it('is off without the variable', () => {
    const app = fakeApp(false)
    expect(enterDemoMode(app, {}, scratch())).toBeNull()
    expect(app.paths.size).toBe(0)
  })

  it('signs in from the profile and stays signed in offline', async () => {
    const profile = await mkdtemp(join(tmpdir(), 'holi-demo-'))
    dirs.push(profile)
    const auth = { token: 'demo', accountId: 1, login: 'ada-holm', name: 'Ada Holm', scopes: [] }
    const data = Buffer.from(JSON.stringify(auth)).toString('base64')
    await writeFile(join(profile, 'github-auth.json'), JSON.stringify({ v: 1, data }))
    const app = fakeApp(false)

    const demo = enterDemoMode(app, { HOLI_DEMO_PROFILE: profile }, scratch())
    expect(app.paths.get('userData')).toBe(profile)
    expect(app.paths.get('sessionData')).toBe(profile)

    const session = await demo!.session()
    expect(session.viewer?.login).toBe('ada-holm')
    await expect(session.api.collaborators('syv-demo/garden')).rejects.toThrow()
    expect(session.viewer?.login).toBe('ada-holm')
  })

  it('answers Google from the stand-in and leaves other hosts alone', async () => {
    const seen: string[] = []
    const global = {
      fetch: (async (input: RequestInfo | URL) => {
        seen.push(input instanceof Request ? input.url : String(input))
        return new Response('{}')
      }) as typeof globalThis.fetch,
    }
    enterDemoMode(
      fakeApp(false),
      { HOLI_DEMO_PROFILE: '/tmp/demo', HOLI_DEMO_GOOGLE: 'http://127.0.0.1:4100' },
      global,
    )
    await global.fetch('https://gmail.googleapis.com/gmail/v1/users/me/profile?x=1')
    await global.fetch('https://www.googleapis.com./calendar/v3/colors')
    await global.fetch('https://example.com/page')
    expect(seen).toEqual([
      'http://127.0.0.1:4100/gmail.googleapis.com/gmail/v1/users/me/profile?x=1',
      'http://127.0.0.1:4100/www.googleapis.com/calendar/v3/colors',
      'https://example.com/page',
    ])

    const unset = { fetch: global.fetch }
    enterDemoMode(fakeApp(false), { HOLI_DEMO_PROFILE: '/tmp/demo' }, unset)
    await expect(unset.fetch('https://www.googleapis.com/calendar/v3/colors')).rejects.toThrow(
      /offline/,
    )
    expect(() =>
      enterDemoMode(
        fakeApp(false),
        {
          HOLI_DEMO_PROFILE: '/tmp/demo',
          HOLI_DEMO_GOOGLE: 'https://google.example',
        },
        scratch(),
      ),
    ).toThrow(/127\.0\.0\.1/)
  })
})
