import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProviderRegistration } from '@holi/shared'
import type { PluginCtx } from '../../../main/plugin-api'
import type { CapabilityTable } from '../../../main/capabilities/registry'
import { protonMain } from '../main'

const originalPath = process.env.PATH
const directories: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  process.env.PATH = originalPath
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  )
})

async function installCli(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'holi-proton-lifecycle-'))
  directories.push(directory)
  const binary = join(directory, 'proton-cli')
  const state = join(directory, 'state')
  await writeFile(state, 'initial')
  await writeFile(
    binary,
    `#!/bin/sh
if [ "$1" = "--version" ]; then echo 'proton version 5.11.0'; exit; fi
if [ "$6" = "login" ]; then
  row='▀▄▀▄▀▄▀▄▀▄▀▄▀▄▀▄▀▄▀▄▀▄'
  i=0
  while [ "$i" -lt 11 ]; do printf '%s\\n' "$row" >&2; i=$((i + 1)); done
  exit 0
fi
state=$(cat '${state}')
if [ "$9" = "contacts" ]; then
  if [ "$state" = throttled ]; then printf '[HTTP 429] Too many requests\n' >&2; exit 5; fi
  if [ "$#" -ne 15 ] || [ "\${10}" != "list" ] || [ "\${11}" != "--keyword=él" ] || [ "\${12}" != "--page" ] || [ "\${13}" != "0" ] || [ "\${14}" != "--limit" ] || [ "\${15}" != "50" ]; then exit 2; fi
  printf '{"contacts":[{"id":"contact","name":"Élodie","emails":["work:alias@example.test"],"email":"elodie@example.test"}],"count":1,"total":1,"page":0,"page_size":50,"has_more":false}'
  exit
fi
profile="$6"
if [ "$state" = expired ]; then printf 'Error: The session of profile "%s" has expired.\n' "$profile" >&2; exit 2; fi
identity="$profile"
if [ "$state" = same ]; then identity=$(cat '${directory}/prior-profile'); fi
printf '{"profile":"%s","session":"valid","unlocked":true,"id":"id-%s","email":"%s@example.test"}' "$profile" "$identity" "$profile"
`,
  )
  await chmod(binary, 0o700)
  process.env.PATH = `${directory}${delimiter}${originalPath ?? ''}`
  return directory
}

describe('Proton profile binding lifecycle', () => {
  it('links all three services to the approved account and refuses a stale disconnect', async () => {
    const directory = await installCli()
    const mode = (value: string) => writeFile(join(directory, 'state'), value)
    let revoked = false
    const metadata = new Map<string, string>()
    let bindings: { kind: string; account: string; bindingId: string }[] = []
    let generation = 0
    let table: CapabilityTable | undefined
    const controller = new AbortController()
    const registered = new Set<string>()
    const contacts = new Map<string, ProviderRegistration<'contacts'>>()
    const ctx = {
      log: () => undefined,
      registerMailProvider: ({ account }: { account: string }) => {
        registered.add(account)
        return () => registered.delete(account)
      },
      registerContactProvider: (service: ProviderRegistration<'contacts'>) => {
        contacts.set(service.account, service)
        return () => contacts.delete(service.account)
      },
      providerAccountSecret: async (_kind: string, account: string) => {
        const value = metadata.get(account)
        return value && !revoked
          ? {
              secret: 'proton-cli-profile:' + JSON.parse(value).profile,
              revision: String(generation),
            }
          : null
      },
      activationSignal: controller.signal,
      register: (_namespaces: readonly string[], value: CapabilityTable) => {
        table = value
        return () => undefined
      },
      providerAccounts: async () =>
        [...metadata.keys()].map((account) => ({ account, connected: !revoked })),
      revokeProviderAccount: async (_account: string, revision: string) => {
        if (revision === String(generation)) revoked = true
      },
      registerProviderAccount: async (account: string, _secret: string, value?: string) => {
        metadata.set(account, value ?? '')
      },
      providerAccountMetadata: async (account: string) => metadata.get(account) ?? null,
      providerBindings: async () => bindings,
      replaceProviderAccountGroup: async (
        observed: string[],
        replacement: { account: string; secret: string; metadata?: string } | null,
      ) => {
        if (
          bindings
            .map(({ bindingId }) => bindingId)
            .sort()
            .join() !== [...observed].sort().join()
        )
          throw new Error('provider account impact changed')
        if (replacement?.metadata) {
          metadata.set(replacement.account, replacement.metadata)
          revoked = false
        }
        bindings = replacement
          ? ['mail', 'calendar', 'contacts'].map((kind) => ({
              kind,
              account: replacement.account,
              bindingId: `binding-${++generation}`,
            }))
          : []
      },
    } as unknown as PluginCtx
    if (!protonMain.activate) throw new Error('Proton plugin is not activatable.')
    protonMain.activate(ctx)
    const connect = async (attempt: string) => {
      const started = await table!['proton.qrBegin']!.run(
        {} as never,
        table!['proton.qrBegin']!.params({ attempt }),
      )
      const capability = table?.['proton.bind']
      if (!capability) throw new Error('Proton binding capability is unavailable.')
      return capability.run({} as never, capability.params({ attempt: started.attempt }))
    }
    await connect('first')
    const first = bindings.find((binding) => binding.kind === 'mail')!
    expect(bindings.map((binding) => binding.kind).sort()).toEqual(['calendar', 'contacts', 'mail'])
    expect(new Set(bindings.map((binding) => binding.account))).toEqual(new Set([first.account]))
    expect([...registered]).toEqual([first.account])
    const lookup = contacts.get(first.account)!.operations.suggestions!
    const controllerForSearch = new AbortController()
    await expect(lookup({ query: 'él' }, controllerForSearch.signal)).resolves.toEqual({
      ok: true,
      value: [
        { name: 'Élodie', address: 'elodie@example.test' },
        { name: 'Élodie', address: 'alias@example.test' },
      ],
    })
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    await mode('throttled')
    await expect(lookup({ query: 'él' }, controllerForSearch.signal)).resolves.toMatchObject({
      ok: false,
      error: { code: 'rate-limited', retryAfterMs: 120_000 },
    })
    expect(revoked).toBe(false)
    await mode('expired')
    await expect(lookup({ query: 'él' }, controllerForSearch.signal)).resolves.toMatchObject({
      ok: false,
      error: { code: 'rate-limited', retryAfterMs: 120_000 },
    })
    expect(revoked).toBe(false)
    clock.mockReturnValue(now + 120_001)
    await expect(lookup({ query: 'él' }, controllerForSearch.signal)).resolves.toMatchObject({
      ok: false,
      error: { code: 'revoked' },
    })
    expect(revoked).toBe(true)
    await writeFile(
      join(directory, 'prior-profile'),
      JSON.parse(metadata.get(first.account)!).profile,
    )
    await mode('same')
    await expect(lookup({ query: 'él' }, controllerForSearch.signal)).resolves.toMatchObject({
      ok: false,
    })
    await connect('reconnect')
    expect(bindings.every(({ account }) => account === first.account)).toBe(true)
    await expect(
      contacts.get(first.account)!.operations.suggestions!(
        { query: 'él' },
        controllerForSearch.signal,
      ),
    ).resolves.toMatchObject({ ok: true })
    await mode('initial')
    await connect('replacement')
    await expect(lookup({ query: 'él' }, controllerForSearch.signal)).resolves.toMatchObject({
      ok: false,
      error: { code: 'unavailable' },
    })
    expect(bindings).toHaveLength(3)
    expect(bindings.every((binding) => binding.account !== first.account)).toBe(true)
    expect([...registered]).toEqual([bindings[0]!.account])
    await expect(
      table!['proton.unlink']!.run(
        {} as never,
        table!['proton.unlink']!.params({ bindingIds: [first.bindingId] }),
      ),
    ).rejects.toThrow('impact changed')
    expect(bindings).toHaveLength(3)
  })
})
