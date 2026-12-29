import { mkdir } from 'node:fs/promises'
import { createCapabilityHost } from '../../src/main/capabilities/dispatch'
import { createCapabilityRegistry } from '../../src/main/capabilities/registry'
import { noCoreServices } from '../../src/main/capabilities/services'
import { createPluginHost, type OpenVault } from '../../src/main/plugin-host/host'
import type { MainPlugin, PluginCtx } from '../../src/main/plugin-api'
import { writeVaultSettings } from '../../src/main/vault/settings'
import { openStandardsMain } from '../../src/plugins/open-standards/main'
import { testCredentials } from './credentials'

const remote = 'holi/standards-test'

export async function standardsHost(root: string): Promise<{
  enable(enabled: boolean): Promise<void>
  ctx(): PluginCtx
  invoke(name: string, params?: unknown): Promise<unknown>
  close(): Promise<void>
}> {
  const userData = root
  const vaultRoot = `${root}/vault`
  await mkdir(vaultRoot, { recursive: true })
  let context: PluginCtx | null = null
  const plugin: MainPlugin = {
    ...openStandardsMain,
    activate: async (ctx) => {
      context = ctx
      return openStandardsMain.activate?.(ctx)
    },
  }
  const registry = createCapabilityRegistry()
  const vault: OpenVault = {
    remote,
    root: vaultRoot,
    pause: () => {},
    resume: () => {},
    drainSync: async () => {},
    syncUnderHold: async () => null,
    commitNow: async () => null,
    repo: { head: async () => 'test' },
  }
  let host: ReturnType<typeof createPluginHost>
  const capabilities = createCapabilityHost({
    registry,
    rootFor: async (at) => (at === remote ? vaultRoot : null),
    get: () => null,
    core: noCoreServices,
    pluginEnabled: async (id, at, allowDrain) => (await host.serving(at, allowDrain)).has(id),
    claims: (at) => host.scanClaimsFor(at),
  })
  host = createPluginHost({
    plugins: [plugin],
    registry,
    userData,
    credentials: testCredentials,
    coreSeeds: [],
    active: () => vault,
    rootFor: async (at) => (at === remote ? vaultRoot : null),
    events: { send: () => {}, listen: () => () => {}, liveRemote: () => remote },
    openAppDoor: (opener, at) => capabilities.openAppDoor(opener, at),
    route: () => () => {},
    binDir: () => '',
    unaskedBinDir: async () => '',
    githubToken: () => null,
    frameOrigin: () => () => {},
    notify: () => false,
    focused: () => false,
    call: async (at, name, params, beforeInvoke, finalization) =>
      (
        await capabilities.dispatch(
          { door: 'ui', remote: at, name, params, beforeInvoke },
          finalization,
        )
      ).value,
  })
  host.setDisplayed(remote)
  await writeVaultSettings(vaultRoot, { committed: { plugins: { 'open-standards': false } } })
  await host.reconcile(vault, 'open')

  return {
    enable: async (enabled) => {
      await writeVaultSettings(vaultRoot, {
        committed: { plugins: { 'open-standards': enabled } },
      })
      host.invalidate(remote)
      await host.reconcile(vault, 'settings')
    },
    ctx: () => {
      if (context === null) throw new Error('Open Standards is not active')
      return context
    },
    invoke: async (name, params = {}) =>
      (await capabilities.dispatch({ door: 'ui', remote, name, params })).value,
    close: async () => {
      await host.stopAll()
      host.setDisplayed(null)
    },
  }
}
