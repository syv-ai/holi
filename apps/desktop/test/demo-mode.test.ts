import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { enterDemoMode } from '../src/main/demo-mode'

const dirs: string[] = []
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true })
})

function fakeApp(isPackaged: boolean) {
  const paths = new Map<string, string>()
  return { isPackaged, setPath: (name: string, path: string) => paths.set(name, path), paths }
}

describe('enterDemoMode', () => {
  it('is ignored by a packaged build', () => {
    const app = fakeApp(true)
    expect(enterDemoMode(app, { HOLI_DEMO_PROFILE: '/tmp/demo' })).toBeNull()
    expect(app.paths.size).toBe(0)
  })

  it('accepts a validated bridge port only for an unpackaged demo', () => {
    const app = fakeApp(false)
    expect(
      enterDemoMode(app, {
        HOLI_DEMO_PROFILE: '/tmp/demo',
        HOLI_DEMO_BRIDGE_PORT: '43127',
      })?.bridgePort,
    ).toBe(43127)
    expect(() =>
      enterDemoMode(fakeApp(false), {
        HOLI_DEMO_PROFILE: '/tmp/demo',
        HOLI_DEMO_BRIDGE_PORT: '65536',
      }),
    ).toThrow(/integer from 1 to 65535/)
    expect(
      enterDemoMode(fakeApp(true), {
        HOLI_DEMO_PROFILE: '/tmp/demo',
        HOLI_DEMO_BRIDGE_PORT: 'invalid',
      }),
    ).toBeNull()
  })

  it('is off without the variable', () => {
    const app = fakeApp(false)
    expect(enterDemoMode(app, {})).toBeNull()
    expect(app.paths.size).toBe(0)
  })

  it('signs in from the profile and stays signed in offline', async () => {
    const profile = await mkdtemp(join(tmpdir(), 'holi-demo-'))
    dirs.push(profile)
    const auth = { token: 'demo', accountId: 1, login: 'ada-holm', name: 'Ada Holm', scopes: [] }
    const data = Buffer.from(JSON.stringify(auth)).toString('base64')
    await writeFile(join(profile, 'github-auth.json'), JSON.stringify({ v: 1, data }))
    const app = fakeApp(false)

    const demo = enterDemoMode(app, { HOLI_DEMO_PROFILE: profile })
    expect(app.paths.get('userData')).toBe(profile)
    expect(app.paths.get('sessionData')).toBe(profile)

    const session = await demo!.session()
    expect(session.viewer?.login).toBe('ada-holm')
    await expect(session.api.collaborators('syv-demo/garden')).rejects.toThrow()
    expect(session.viewer?.login).toBe('ada-holm')
  })
})
