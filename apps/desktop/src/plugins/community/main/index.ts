/// <reference types="electron-vite/node" />
import { join } from 'node:path'
import { communityPluginsSignature } from '@holi/shared'
import {
  installedInfos,
  readDefaultAgent,
  remoteUrl,
  type MainPlugin,
} from '../../../main/plugin-api'
import { COMMUNITY_INFO } from '../info'
import hintBridge from '../shared/hint-bridge.js?asset&asarUnpack'
import renderBridge from '../shared/render-source.js?asset&asarUnpack'
import { createRenderDisplays } from './render-displays'
import {
  COMMUNITY_NAMESPACES,
  communityCapabilities,
  createCommunityServers,
  type CommunityDeps,
  linkRunningCommands,
  listPlugins,
  refreshInstalledPins,
  runChecks,
  seedRunningApps,
  unlinkWhenOff,
} from './capabilities'
import { createChecks } from './checks'
import { pluginsDir } from './store'
import { assertInstallLaunchable, communityOwner } from './owner'
import { createCommunityAgentDelegation, type AgentDelegationDeps } from './agent-delegation'
import { readManifest } from './fetch'
import { canonicalJson } from './skill-release'
import { createBackgroundServers } from './background-servers'
import { unlinkCommands } from './commands'

export const communityMain: MainPlugin = {
  info: COMMUNITY_INFO,
  seed: {
    id: 'community',
    once: {},
    shipped: {},
    fragments: {
      '.claude/settings.json': [{ permissions: { allow: ['Bash(holi community path:*)'] } }],
    },
  },
  activate(ctx) {
    const owner = communityOwner({ userData: ctx.userData })
    const { store, consent } = owner
    const checks = createChecks()
    let draining = false
    let beginDrain!: () => void
    const drainStarted = new Promise<void>((resolve) => {
      beginDrain = resolve
    })
    const delegation = createCommunityAgentDelegation({
      userData: ctx.userData,
      root: ctx.root,
      remote: ctx.remote,
      snapshot: async (id) => {
        if (ctx.activationSignal.aborted) return null
        assertInstallLaunchable(store, id)
        const row = (await listPlugins(ctx.root, { store, consent, checks })).find(
          (row) => row.id === id,
        )
        if (!row?.running || !row.agent) return null
        const install = await store.get(id)
        if (!install) return null
        const manifest = await readManifest(store.codeDir(install))
        if (canonicalJson(manifest) !== canonicalJson(install.manifest)) return null
        assertInstallLaunchable(store, id)
        if (ctx.activationSignal.aborted) return null
        return { source: install.source, manifest, pin: row.pin, allow: row.agent.allow }
      },
      consentReadable: () => consent.readable(),
      provider: readDefaultAgent,
      launch: async (_owner, run) =>
        (await ctx.call(run.provider === 'codex' ? 'agent.job' : 'agent.launch', {
          ...run,
          name: `[community:${_owner.split('\0')[2]}] ${run.name}`,
        })) as Awaited<ReturnType<AgentDelegationDeps['launch']>>,
      stop: async (_owner, id) => {
        if (ctx.activationSignal.aborted && !draining) await drainStarted
        return (await ctx.call('agent.stop', { id })) as Awaited<
          ReturnType<AgentDelegationDeps['stop']>
        >
      },
      privateRoute: ctx.privateRoute,
    })
    let background: ReturnType<typeof createBackgroundServers> | undefined
    let backgroundDrain: Promise<void> | undefined
    let agentDrain: Promise<void> | undefined
    const attachment = owner.attach(ctx.root, ctx.remote, {
      activationSignal: ctx.activationSignal,
      emit: ctx.emit,
      frameOrigin: ctx.frameOrigin,
      forgetCheck: (id) => checks.forget(ctx.root, id),
      drainAgents: (id) => delegation.drainInstall(id),
      serverState: (id, state) => background?.observe(id, state),
    })
    attachment.signal.addEventListener(
      'abort',
      () => {
        backgroundDrain = background?.dispose()
        void backgroundDrain?.catch(() => {})
        agentDrain = delegation.close()
        void agentDrain.catch(() => {})
        void checks.stop().catch(() => {})
      },
      { once: true },
    )
    ctx.hear('agent', 'turn-end', (payload) => {
      const end = payload as { id?: unknown; pending?: unknown }
      if (typeof end?.id === 'string' && typeof end.pending === 'number')
        delegation.turnEnded(end.id, end.pending)
    })
    ctx.hear('agent', 'sessions', (payload) => {
      if (!Array.isArray(payload)) return
      delegation.observe(
        payload
          .filter(
            (item): item is { id: string; state?: string; outcome?: string } =>
              item !== null && typeof item === 'object' && typeof item.id === 'string',
          )
          .map((item) => ({ id: item.id, state: item.outcome ?? item.state })),
      )
    })
    const deps: CommunityDeps = {
      ...owner,
      delegation,
      context: { root: ctx.root, remote: ctx.remote },
      git: { url: remoteUrl, token: ctx.githubToken },
      token: ctx.githubToken,
      firstPartyIds: () => installedInfos().map((p) => p.id),
      bridgeScript: () => hintBridge,
      renderBridgeScript: () => renderBridge,
      scratch: join(pluginsDir(ctx.userData), '.staging'),
      checks,
      signal: attachment.signal,
      live: attachment.isLive,
      run: (work) => attachment.run(() => work()),
      emit: (remote, name, payload) => {
        if (attachment.isLive()) ctx.emit(remote, name, payload)
      },
    }
    const servers = createCommunityServers(deps)
    background = createBackgroundServers({
      servers,
      context: { root: ctx.root, remote: ctx.remote },
      changed: () => {
        if (attachment.isLive()) ctx.emit(ctx.remote, 'check', null)
      },
    })
    const renderDisplays = createRenderDisplays({
      servers,
      issueOwner: ctx.issueSubscriptionDisplayOwner,
    })
    ctx.on(
      'render-display',
      (_remote, payload) => renderDisplays.intent(payload),
      (_remote, payload) => {
        renderDisplays.intent(payload)
        return () => true
      },
    )
    attachment.signal.addEventListener('abort', () => renderDisplays.dispose(), { once: true })
    deps.renderDisplays = renderDisplays
    deps.servers = servers
    deps.background = background
    ctx.register(COMMUNITY_NAMESPACES, communityCapabilities(deps))
    const refresh = async (signal: AbortSignal) => {
      renderDisplays.retireAll()
      await owner.admit(async () => {
        if (signal.aborted) return
        try {
          await refreshInstalledPins(ctx.root, {
            store,
            consent,
            git: { url: remoteUrl, token: ctx.githubToken },
            signal,
          })
          if (signal.aborted) return
          await seedRunningApps(ctx.root, { store, consent, signal, live: attachment.isLive })
          if (signal.aborted) return
          await linkRunningCommands(ctx.root, { store, consent })
          if (!signal.aborted) ctx.emit(ctx.remote, 'commands', null)
        } catch (error) {
          if (signal.aborted || !attachment.isLive()) throw error
          const cleanup = await Promise.allSettled([
            unlinkCommands(ctx.root),
            delegation.reconcile(),
          ])
          const failures = cleanup
            .filter((result) => result.status === 'rejected')
            .map((result) => result.reason)
          if (failures.length) throw new AggregateError([error, ...failures])
          throw error
        }
      })
      if (signal.aborted) return
      const cleanup = await Promise.allSettled([
        delegation.reconcile(),
        background!.reconcile({ admit: false }),
        (async () => {
          const rows = await listPlugins(ctx.root, { store, consent, checks })
          const ready = new Set(rows.filter((row) => row.running).map((row) => row.id))
          await owner.supervisor.stopAll((key) => {
            const [root, id] = key.split('\0')
            return root === ctx.root && !ready.has(id!)
          })
        })(),
      ])
      const failures = cleanup.filter((result) => result.status === 'rejected')
      if (failures.length === 1) throw failures[0]!.reason
      if (failures.length) throw new AggregateError(failures.map((result) => result.reason))
      if (signal.aborted) return
      await background!.reconcile()
      if (signal.aborted) return
      const asked = await runChecks(ctx.root, { ...owner, checks, signal }, { passive: true })
      if (asked && !signal.aborted) ctx.emit(ctx.remote, 'check', null)
    }
    const follow = () =>
      attachment.refresh(refresh).catch((err) => {
        if (!attachment.signal.aborted) console.error('[community] refresh:', err)
      })
    attachment.observeMutations(refresh)
    void follow()
    let signature: string | null = null
    ctx.onSnapshot((snapshot) => {
      const next = communityPluginsSignature(snapshot.files)
      if (next === signature) return
      const first = signature === null
      signature = next
      if (!first) {
        renderDisplays.retireAll()
        void follow()
      }
    })
    return async () => {
      draining = true
      beginDrain()
      await attachment.close(async () => {
        const proofs = await Promise.allSettled([
          checks.stop(),
          agentDrain ?? delegation.close(),
          backgroundDrain ?? background!.dispose(),
        ])
        const [unlinked] = await Promise.allSettled([unlinkWhenOff(ctx.root, installedInfos())])
        for (const proof of proofs) {
          if (proof.status !== 'rejected') continue
          if (unlinked?.status === 'rejected')
            console.error('[community] commands:', unlinked.reason)
          throw proof.reason
        }
        if (unlinked?.status === 'rejected') throw unlinked.reason
      })
    }
  },
}
