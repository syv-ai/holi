import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { PluginCtx } from '../../../main/plugin-api'
import type { CapabilityTable } from '../../../main/capabilities/registry'
import { protonMain } from '../main'

const originalPath = process.env.PATH
const directories: string[] = []

afterEach(async () => {
  process.env.PATH = originalPath
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  )
})

async function installCli(): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'holi-proton-lifecycle-'))
  directories.push(directory)
  const binary = join(directory, 'proton-cli')
  await writeFile(
    binary,
    `#!/bin/sh
if [ "$1" = "--version" ]; then echo 'proton version 5.11.0'; exit; fi
profile="$6"
printf '{"profile":"%s","session":"valid","unlocked":true,"id":"id-%s","email":"%s@example.test"}' "$profile" "$profile" "$profile"
`,
  )
  await chmod(binary, 0o700)
  process.env.PATH = `${directory}${delimiter}${originalPath ?? ''}`
}

describe('Proton profile binding lifecycle', () => {
  it('switches only the selected vault service and refuses a stale disconnect', async () => {
    await installCli()
    const metadata = new Map<string, string>()
    let bindings: { kind: string; account: string; bindingId: string }[] = []
    let generation = 0
    let table: CapabilityTable | undefined
    const controller = new AbortController()
    const ctx = {
      activationSignal: controller.signal,
      register: (_namespaces: readonly string[], value: CapabilityTable) => {
        table = value
        return () => undefined
      },
      providerAccounts: async () =>
        [...metadata.keys()].map((account) => ({ account, connected: true })),
      registerProviderAccount: async (account: string, _secret: string, value?: string) => {
        metadata.set(account, value ?? '')
      },
      providerAccountMetadata: async (account: string) => metadata.get(account) ?? null,
      providerBindings: async () => bindings,
      bindProviderAccount: async (kind: string, account: string) => {
        bindings = bindings.filter((binding) => binding.kind !== kind)
        bindings.push({ kind, account, bindingId: `binding-${++generation}` })
      },
      unlinkProviderAccount: async (kind: string, account: string, bindingId?: string) => {
        const binding = bindings.find((item) => item.kind === kind && item.account === account)
        if (binding?.bindingId !== bindingId) throw new Error('provider account impact changed')
        bindings = bindings.filter((item) => item !== binding)
      },
    } as unknown as PluginCtx
    if (!protonMain.activate) throw new Error('Proton plugin is not activatable.')
    protonMain.activate(ctx)
    const connect = async (profile: string, selected: ('mail' | 'contacts')[]) => {
      const capability = table?.['proton.bind']
      if (!capability) throw new Error('Proton binding capability is unavailable.')
      return capability.run({} as never, capability.params({ profile, services: selected }))
    }
    await connect('work', ['mail', 'contacts'])
    const first = bindings.find((binding) => binding.kind === 'mail')!
    const otherService = bindings.find((binding) => binding.kind === 'contacts')!
    await connect('personal', ['mail'])
    expect(bindings).toHaveLength(2)
    expect(bindings.find((binding) => binding.kind === 'mail')).not.toMatchObject({
      account: first.account,
    })
    expect(bindings).toContainEqual(otherService)
    await expect(
      table!['proton.unlink']!.run(
        {} as never,
        table!['proton.unlink']!.params({
          kind: 'mail',
          account: first.account,
          bindingId: first.bindingId,
        }),
      ),
    ).rejects.toThrow('impact changed')
    expect(bindings).toHaveLength(2)
  })
})
