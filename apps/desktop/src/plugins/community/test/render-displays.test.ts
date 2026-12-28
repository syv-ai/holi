import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, test, vi } from 'vitest'
import { rig, REMOTE, TASKS } from '../../../../test/helpers/router-fixtures'
import { seedVault } from '../../../../test/helpers/seed'
import { createRouter } from '../../../main/router'
import { createSubscriptionDisplayOwners } from '../../../main/vault/subscription-display-owners'
import type { CapabilityContext } from '../../../main/plugin-api'
import { createCommunityServers, type CommunityDeps } from '../main/capabilities'
import { createChecks } from '../main/checks'
import { createConsentStore } from '../main/consent'
import { createInstallStore } from '../main/store'
import { createSupervisor } from '../main/supervisor'
import { createRenderDisplays } from '../main/render-displays'
import { installCommunityCatalogue } from './catalogue'

const supervisors: ReturnType<typeof createSupervisor>[] = []
afterEach(async () => {
  for (const supervisor of supervisors.splice(0)) await supervisor.dispose()
})
const git = (root: string, ...args: string[]) =>
  execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim()
const commit = (root: string) => {
  git(root, 'add', '.')
  git(
    root,
    '-c',
    'core.hooksPath=/dev/null',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'content',
  )
}

async function fixture() {
  installCommunityCatalogue()
  const h = await rig({}, undefined, { initializeGit: false })
  const { root, userData, host, session } = h
  git(root, 'init', '-b', 'main')
  git(root, 'config', 'user.name', 'Test')
  git(root, 'config', 'user.email', 'test@example.invalid')
  git(root, 'remote', 'add', 'origin', `https://github.com/${REMOTE}.git`)
  git(root, 'config', '--local', 'protocol.https.allow', 'never')
  await mkdir(join(root, 'talk.deck'), { recursive: true })
  await writeFile(join(root, 'talk.deck/slides.md'), 'before\n')
  await writeFile(join(root, 'talk.deck/sibling.md'), 'before\n')
  await writeFile(
    join(root, '.holi/settings/plugins.yaml'),
    'plugins:\n  community: true\n  sample: true\n',
  )
  commit(root)
  const owners = createSubscriptionDisplayOwners()
  const caller = createRouter({
    subscriptionDisplayOwners: owners,
    registry: h.registry,
    session,
    host,
    userData,
    seed: seedVault,
    plugins: {
      reconcile: async () => {},
      invalidate: () => {},
      setDisplayed: () => {},
      syncBackground: async () => {},
      failures: () => ({}),
      scanClaimsFor: TASKS,
      editorSaved: () => {},
    },
    vaultRoot: join(h.base, 'Holi'),
    openExternal: async () => {},
    trashItem: h.trashItem,
    showItemInFolder: h.showItemInFolder,
  }).createCaller({})
  await caller.vaults.open({ remote: REMOTE })
  const active = host.active()!
  active.pause('render display regression')
  await active.drainSync()
  active.repo.push = vi.fn(async () => ({ kind: 'nothing-to-push' as const }))
  active.repo.pull = vi.fn(async () => ({ kind: 'up-to-date' as const }))
  Object.defineProperty(session, 'viewer', { configurable: true, value: { accountId: 42 } })
  await caller.subscriptions.set({ remote: REMOTE, path: 'talk.deck', enabled: true })
  await writeFile(join(root, 'talk.deck/slides.md'), 'installed source\n')
  await writeFile(join(root, 'talk.deck/sibling.md'), 'unseen sibling\n')
  commit(root)
  const folder = join(h.base, 'plugin')
  await mkdir(folder)
  await writeFile(
    join(folder, 'serve.cjs'),
    "require('node:http').createServer((q,r)=>r.end(q.url==='/reporter.js'?require('node:fs').readFileSync(process.env.HOLI_RENDER_BRIDGE_SCRIPT):String(process.pid))).listen(Number(process.argv[2]),'127.0.0.1')",
  )
  const store = createInstallStore(userData)
  await store.put({
    id: 'sample',
    source: { kind: 'dev', folder },
    setup: 'ok',
    manifest: {
      id: 'sample',
      name: 'Sample',
      version: '1.0.0',
      opens: [],
      folder: { suffix: '.deck', entry: 'slides.md' },
      serve: [process.execPath, 'serve.cjs', '{port}', '{file}'],
      sidebar: { label: 'Sample', icon: 'plug', serve: [process.execPath, 'serve.cjs', '{port}'] },
    },
  })
  await writeFile(
    join(folder, 'holi-plugin.json'),
    JSON.stringify((await store.get('sample'))!.manifest),
  )
  const supervisor = createSupervisor({
    firstPort: 4800,
    graceMs: 100,
    onState() {},
    frameOrigin: () => () => {},
  })
  supervisors.push(supervisor)
  const deps: CommunityDeps = {
    store,
    supervisor,
    consent: createConsentStore(join(userData, 'plugin-consent.json')),
    checks: createChecks(),
    bridgeScript: () => null,
    renderBridgeScript: () => fileURLToPath(new URL('../shared/render-source.js', import.meta.url)),
    scratch: folder,
    git: { url: () => '', token: () => null },
    token: () => null,
    firstPartyIds: () => [],
    emit() {},
    mutate: (work) => work(),
  }
  const servers = createCommunityServers(deps)
  const displays = createRenderDisplays({
    servers,
    issueOwner: ({ path, valid }) => owners.issue({ remote: REMOTE, root, path, valid }),
  })
  const ctx = { root, remote: REMOTE } as CapabilityContext
  const capture = async (lease: string) => {
    const id = crypto.randomUUID()
    const display = await displays.open(ctx, { id, lease })
    const fingerprint = () =>
      caller.subscriptions.fingerprintForDisplay({ remote: REMOTE, ...display })
    const first = await fingerprint()
    const captured = first.receipt === null ? await fingerprint() : first
    expect(captured.fingerprint).toBe(first.fingerprint)
    if (!captured.receipt) throw new Error('No receipt for the committed display entry.')
    return { ...display, ...captured, receipt: captured.receipt, id }
  }
  return { ...h, caller, servers, displays, supervisor, ctx, capture }
}

test('an installed committed entry acknowledges only the served entry, never its sibling', async () => {
  const h = await fixture()
  const acquired = await h.servers.acquire(h.ctx, 'talk.deck')
  const moduleSource = await (await fetch(`http://127.0.0.1:${acquired.port}/reporter.js`)).text()
  const module = await import(
    `data:text/javascript;base64,${Buffer.from(moduleSource).toString('base64')}`
  )
  const reporter = module.createRenderSourceReporter()
  const fingerprint = createHash('sha256').update('installed source\n').digest('hex')
  expect(() => {
    reporter.pending(1)
    reporter.installed({
      renderGeneration: 1,
      fingerprint,
    })
    reporter.dispose()
  }).not.toThrow()
  const display = await h.capture(acquired.lease)
  expect(display.path).toBe('talk.deck/slides.md')
  expect(display.fingerprint).toBe(fingerprint)
  await h.caller.subscriptions.acknowledgeDisplay({
    remote: REMOTE,
    path: display.path,
    receipt: display.receipt,
  })
  const state = JSON.parse(await readFile(join(h.userData, 'subscription-seen.json'), 'utf8'))
  expect(state.remotes[REMOTE]).toEqual({
    'talk.deck/slides.md': { seen: git(h.root, 'rev-parse', 'HEAD'), previous: null },
  })
  await h.servers.release(acquired.lease)
})

test('sidebar, released, replaced and crashed exact leases cannot publish captured evidence', async () => {
  const h = await fixture()
  const sidebar = await h.servers.sidebarAcquire(h.ctx, 'sample')
  await expect(h.displays.open(h.ctx, { id: 'sidebar', lease: sidebar.lease })).rejects.toThrow()
  await h.servers.release(sidebar.lease)
  for (const change of ['release', 'replace', 'crash']) {
    const acquired = await h.servers.acquire(h.ctx, 'talk.deck')
    const display = await h.capture(acquired.lease)
    const held = change === 'release' ? await h.servers.acquire(h.ctx, 'talk.deck') : null
    if (change === 'release') await h.servers.release(acquired.lease)
    else if (change === 'replace') await h.supervisor.stopAll()
    else {
      const pid = Number(await (await fetch(`http://127.0.0.1:${acquired.port}`)).text())
      process.kill(pid, 'SIGTERM')
      await vi.waitFor(() =>
        expect(h.supervisor.state(`${h.root}\0sample\0talk.deck`)?.state).not.toBe('running'),
      )
    }
    const replacement = held ?? (await h.servers.acquire(h.ctx, 'talk.deck'))
    expect(replacement.port).toBe(acquired.port)
    await expect(
      h.caller.subscriptions.acknowledgeDisplay({
        remote: REMOTE,
        path: display.path,
        receipt: display.receipt,
      }),
    ).rejects.toThrow()
    await expect(h.displays.open(h.ctx, { id: change, lease: acquired.lease })).rejects.toThrow()
    await h.servers.release(replacement.lease)
    await h.servers.release(acquired.lease)
  }
})

test('retirement before admission and during capture never revives a display', async () => {
  const h = await fixture()
  const acquired = await h.servers.acquire(h.ctx, 'talk.deck')
  await expect(
    h.servers.displayEntry({ ...h.ctx, remote: 'other/vault' }, acquired.lease),
  ).rejects.toThrow()
  h.displays.intent({ id: 'already-retired', active: false })
  await expect(
    h.displays.open(h.ctx, { id: 'already-retired', lease: acquired.lease }),
  ).rejects.toThrow()
  const opening = h.displays.open(h.ctx, { id: 'delayed', lease: acquired.lease })
  h.displays.intent({ id: 'delayed', active: false })
  await expect(opening).rejects.toThrow()
  const captured = await h.capture(acquired.lease)
  h.displays.intent({ id: captured.id, active: false })
  await expect(
    h.caller.subscriptions.acknowledgeDisplay({
      remote: REMOTE,
      path: captured.path,
      receipt: captured.receipt,
    }),
  ).rejects.toThrow()
  await h.servers.release(acquired.lease)
})
