import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { buildCredentialApp } from './credential-build.mjs'
import { validateCredentialBuildIdentity } from './credential-evidence.mjs'
import { ownCredentialSimulator } from './credential-device.mjs'
import { runCommand } from './host-checks.mjs'
import { bootSimulator } from './simulator-boot.mjs'
import { runIOSLifecycle } from './ios-run-lifecycle.mjs'
import { createManagedGitFixture } from './managed-git-fixture.mjs'
import { publishShellEvidence, validateRequestedTests } from './shell-evidence.mjs'
export { validateRequestedTests } from './shell-evidence.mjs'

export function selectShellPhases(phases, selectors) {
  const names = phases.map(({ name }) => name)
  const selected = new Set()
  for (const selector of selectors) {
    if (
      typeof selector !== 'string' ||
      !selector ||
      (selector.includes('*') && !selector.endsWith('*'))
    )
      throw new Error('Invalid shell phase selector')
    const prefix = selector.endsWith('*') ? selector.slice(0, -1) : undefined
    const matches = names.filter((name) => (prefix ? name.startsWith(prefix) : name === selector))
    if (!matches.length) throw new Error(`Unknown shell phase selector: ${selector}`)
    for (const name of matches) {
      if (selected.has(name)) throw new Error(`Duplicate shell phase selection: ${name}`)
      selected.add(name)
    }
  }
  return phases.filter(({ name }) => selected.has(name))
}

const cwd = fileURLToPath(new URL('..', import.meta.url))
const bundleId = 'ai.syv.holi.compatibility'

export function validateNoteMutations(before, after, mutations) {
  const expected = { ...before }
  for (const [path, bytes] of Object.entries(mutations)) {
    if (bytes === null) {
      assert.ok(path in before, `Missing relocation source: ${path}`)
      delete expected[path]
    } else expected[path] = createHash('sha256').update(bytes).digest('hex')
  }
  assert.deepEqual(after, expected, 'Unexpected vault byte mutation')
  return Object.keys(mutations).sort()
}

export function validateNativeFocus(observations, targets) {
  assert.ok(targets.length > 0)
  let cursor = 0
  for (const event of observations) {
    if (!(event.voiceOver === true || event.switchControl === true)) continue
    if (event.focused === targets[cursor] || event.reported === targets[cursor]) cursor++
    if (cursor === targets.length) return targets
  }
  assert.fail(`Missing authentic assistive-technology focus: ${targets.slice(cursor).join(', ')}`)
}

async function recordSimulatorVideo({ simulator, video, signal }) {
  const child = spawn('xcrun', ['simctl', 'io', simulator, 'recordVideo', '--codec=h264', video], {
    detached: true,
    stdio: 'ignore',
  })
  const closed = new Promise((resolve) => {
    child.once('error', (error) => resolve({ error }))
    child.once('close', (code, signal) => resolve({ code, signal }))
  })
  const stop = async () => {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      try {
        process.kill(-child.pid, 'SIGINT')
      } catch (error) {
        if (error.code !== 'ESRCH') throw error
      }
    }
    let timeout
    const result = await Promise.race([
      closed,
      new Promise((resolve) => {
        timeout = setTimeout(() => resolve(null), 10_000)
      }),
    ])
    clearTimeout(timeout)
    if (!result && child.pid) {
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch (error) {
        if (error.code !== 'ESRCH') throw error
      }
      await closed
      throw new Error('Owned simulator video recorder did not stop')
    }
    if (result.error) throw result.error
    assert.equal(result.code, 0, 'Owned simulator video recorder failed')
    assert.ok((await stat(video)).size > 0, 'Owned simulator video is empty')
  }
  try {
    const started = Date.now()
    while (Date.now() - started < 5000) {
      if (child.exitCode !== null || child.signalCode !== null)
        throw new Error('Owned simulator video recorder exited before the UI phase')
      try {
        await stat(video)
        return stop
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
      }
      await sleep(50, undefined, { signal })
    }
    throw new Error('Owned simulator video recorder did not create its artifact')
  } catch (error) {
    await stop()
    throw error
  }
}

export async function finalizeShellResources({ cleanup, resources, device, fixture, buildRoot }) {
  let simulatorCleanup
  const [fixtureDrained] = await Promise.all([
    fixture ? cleanup('managed-git-fixture', () => fixture.close()) : Promise.resolve(true),
    device
      ? cleanup('owned-simulator', async () => {
          simulatorCleanup = await device.cleanup()
          assert.equal(simulatorCleanup.simulatorRemoved, true)
        })
      : Promise.resolve(true),
  ])
  await cleanup('owned-build-and-project', async () => {
    assert.ok(fixtureDrained, 'Owned build retained because fixture drainage is unconfirmed')
    assert.ok(
      !resources.some(
        ({ resource, status }) =>
          resource.startsWith('work-command-drain:') && status !== 'confirmed',
      ),
      'Owned build retained because process drainage is unconfirmed',
    )
    await rm(buildRoot, { recursive: true, force: true })
  })
  return simulatorCleanup
}

async function runShellSimulator() {
  assert.equal(process.platform, 'darwin', 'Shell acceptance requires macOS and Xcode')
  const runId = randomUUID()
  const repository = await realpath(
    await runCommand('git', ['rev-parse', '--show-toplevel'], { cwd, drainProcessGroup: true }),
  )
  const artifacts = process.env.HOLI_IOS_ARTIFACTS ?? (await mkdtemp('/tmp/holi-shell-evidence-'))
  const privateArtifacts =
    process.env.HOLI_IOS_PRIVATE ?? (await mkdtemp('/tmp/holi-shell-private-'))
  await mkdir(privateArtifacts, { recursive: true, mode: 0o700 })
  assert.ok(resolve(artifacts).startsWith('/tmp/'))
  assert.ok(resolve(privateArtifacts).startsWith('/tmp/'))
  const buildRoot = `/tmp/holi-shell-build-${runId}`
  const receipts = []
  const signalController = new AbortController()
  const interrupt = () => signalController.abort(new Error('Shell acceptance interrupted'))
  process.on('SIGINT', interrupt)
  process.on('SIGTERM', interrupt)
  const receipt = (name, data) =>
    writeFile(join(privateArtifacts, name), JSON.stringify(data, null, 2), { mode: 0o600 })
  let device
  let simulator
  let fixture
  let project
  let projectRoot
  let appData
  let provenance
  let primaryError
  const selectedPhaseNames = process.env.HOLI_IOS_PHASE?.split(',').filter(Boolean) ?? []
  const upgradeEnabled = process.env.HOLI_IOS_UPGRADE === '1'
  const expectedTests = []
  let cleanupResult
  let finalizationCommand
  try {
    await runIOSLifecycle(
      {
        runId,
        cwd,
        signal: signalController.signal,
        workBudgetMs: Number(process.env.HOLI_IOS_WORK_BUDGET_MS ?? 60 * 60_000),
        finalizationBudgetMs: Number(process.env.HOLI_IOS_FINALIZATION_BUDGET_MS ?? 2 * 60_000),
        artifacts: privateArtifacts,
        writeReceipt: (value) => receipt('whole-run-cleanup.json', value),
        finalize: async ({ cleanup, command, resources }) => {
          finalizationCommand = command
          cleanupResult = await finalizeShellResources({
            cleanup,
            resources,
            device,
            fixture,
            buildRoot,
          })
        },
      },
      async ({ command, signal }) => {
        const sourceHead = await command('git', ['rev-parse', 'HEAD'], { drainProcessGroup: true })
        assert.match(sourceHead, /^[0-9a-f]{40}$/)
        assert.equal(
          await command('git', ['status', '--porcelain'], { drainProcessGroup: true }),
          '',
        )
        const xcode = await command('xcodebuild', ['-version'], { drainProcessGroup: true })
        const runtimes = JSON.parse(
          await command('xcrun', ['simctl', 'list', 'runtimes', '--json'], {
            drainProcessGroup: true,
          }),
        ).runtimes
        const deviceType =
          process.env.HOLI_IOS_DEVICE_TYPE ?? 'com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro'
        const requestedRuntime = process.env.HOLI_IOS_RUNTIME
        const runtime = runtimes
          .filter(
            (item) =>
              item.isAvailable &&
              item.platform === 'iOS' &&
              Number(item.version.split('.')[0]) >= 26 &&
              (!requestedRuntime || item.identifier === requestedRuntime) &&
              item.supportedDeviceTypes.some((type) => type.identifier === deviceType),
          )
          .sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }))[0]
        assert.ok(runtime, 'No compatible available iOS 26+ runtime')
        await mkdir(buildRoot, { mode: 0o700 })
        fixture = await createManagedGitFixture(buildRoot)
        const missingEndpoint = await fixture.addRemote('fixture/missing')
        const cancelEndpoint = await fixture.addRemote('fixture/cancel')
        const partialEndpoint = await fixture.addRemote('fixture/partial')
        const shellSyncEndpoint = await fixture.addRemote('fixture/shell')
        fixture.setTransport('fixture/partial', 'partial')
        const app = await buildCredentialApp({
          root: buildRoot,
          sourceHead,
          command,
          receipts,
          signal,
          release: upgradeEnabled,
          buildNumber: 1,
        })
        const info = JSON.parse(
          await command(
            '/usr/bin/plutil',
            ['-convert', 'json', '-o', '-', join(app, 'Info.plist')],
            { drainProcessGroup: true },
          ),
        )
        const build = validateCredentialBuildIdentity(info, bundleId)
        if (upgradeEnabled) assert.equal(build.build, '1')
        const hash = async (path) =>
          createHash('sha256')
            .update(await readFile(join(app, path)))
            .digest('hex')
        provenance = {
          sourceHead,
          xcode,
          runtime: runtime.identifier,
          deviceType,
          signing: 'xcode-simulator-adhoc',
          provisioning: false,
          buildIdentity: build.build,
          builtApp: build,
          binaryHash: await hash('mobile'),
          bundleHash: await hash('app/bundle.mjs'),
        }
        await receipt('provenance.json', provenance)
        device = ownCredentialSimulator({
          name: `holi-shell-${runId}`,
          runtime: runtime.identifier,
          deviceType,
          command: (exe, args, options) =>
            command(exe, args, { ...options, drainProcessGroup: true }),
          cleanupCommand: (...args) => finalizationCommand(...args),
        })
        simulator = await device.create()
        await receipt('simulator.json', { simulator, runId })
        await bootSimulator({
          simulator,
          artifacts: privateArtifacts,
          runId,
          command: (exe, args, options) =>
            command(exe, args, { ...options, drainProcessGroup: true }),
          signal,
          metadata: { xcode, runtime: runtime.identifier, deviceType },
        })
        await command('xcrun', ['simctl', 'keychain', simulator, 'add-root-cert', fixture.cert], {
          drainProcessGroup: true,
        })
        await command('xcrun', ['simctl', 'install', simulator, app], { drainProcessGroup: true })
        const dataContainer = await command(
          'xcrun',
          ['simctl', 'get_app_container', simulator, bundleId, 'data'],
          { drainProcessGroup: true },
        )
        appData = join(dataContainer, 'Documents')
        await writeFile(
          join(appData, `shell-fixture-${runId}.json`),
          JSON.stringify({
            runId,
            username: fixture.username,
            password: fixture.password,
            endpoints: {
              'fixture/vault': fixture.endpoint,
              'fixture/missing': missingEndpoint,
              'fixture/cancel': cancelEndpoint,
              'fixture/partial': partialEndpoint,
              'fixture/shell': shellSyncEndpoint,
            },
          }),
          { mode: 0o600 },
        )
        const shellFixture = join(appData, 'vaults', 'fixture', 'shell')
        await mkdir(shellFixture, { recursive: true })
        const gitHome = join(buildRoot, 'fixture-git-home')
        const gitTemplates = join(buildRoot, 'fixture-git-templates')
        await mkdir(gitHome, { mode: 0o700 })
        await mkdir(gitTemplates, { mode: 0o700 })
        const gitEnv = {
          ...process.env,
          HOME: gitHome,
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_TEMPLATE_DIR: gitTemplates,
          GIT_TERMINAL_PROMPT: '0',
          GIT_AUTHOR_NAME: 'Holi Shell Fixture',
          GIT_AUTHOR_EMAIL: 'shell-fixture@invalid.example',
          GIT_COMMITTER_NAME: 'Holi Shell Fixture',
          GIT_COMMITTER_EMAIL: 'shell-fixture@invalid.example',
          GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z',
          GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z',
        }
        await writeFile(join(shellFixture, 'README.md'), 'Disposable offline shell fixture.\n')
        await writeFile(join(shellFixture, 'main.md'), 'main branch bytes\n')
        await writeFile(join(shellFixture, 'selected.md'), 'Shell copy of the selected note.\n')
        await mkdir(join(shellFixture, 'Projects'), { recursive: true })
        await mkdir(join(shellFixture, 'Empty'), { recursive: true })
        await mkdir(join(shellFixture, 'Assets'), { recursive: true })
        await writeFile(join(shellFixture, 'Projects', 'nested.md'), 'Nested source fixture.\n')
        await writeFile(
          join(shellFixture, 'Editing.md'),
          '\uFEFF---\r\ntitle: Kept\r\n---\r\nOriginal [link](Note%2002.md)\r\nliteral \\r stays\n',
        )
        await writeFile(join(shellFixture, 'Suspension.md'), '')
        const relocationFixtures = {
          'Relocate.md':
            '\uFEFF---\r\ntitle: Unchanged title\r\n---\r\nrelocation needle [asset](Assets/image.png)\r\n[self](Relocate.md)\r\n',
          'Relocation backlinks.md':
            '[inline](Relocate.md#heading)\n[[Relocate.md|Wiki label]]\n[reference][target]\n\n[target]: Relocate.md "Kept"\n![asset](Assets/image.png)\n`[literal](Relocate.md)`\n',
          'Move away.md': 'Move-away body.\n',
          'Focus rename.md': 'Focus body.\n',
          'Refused.md': 'Refused body.\n',
          'Stale move.md': 'Original stale body.\n',
          'Metadata move.md': 'Metadata body.\n',
          'Pending metadata move.md': 'Metadata body.\n',
          'Overlay move.md': 'Overlay body.\n',
          'Navigation move.md': 'Navigation body.\n',
        }
        for (let index = 1; index <= 20; index++) {
          const number = String(index).padStart(2, '0')
          relocationFixtures[`A relocation pages/Match ${number}.md`] =
            `relocation needle scrolling page ${number}.\n`
        }
        await writeFile(
          join(shellFixture, 'Searchable.md'),
          'needle body fixture for literal search.\n',
        )
        await writeFile(join(shellFixture, 'PathOnly.md'), 'A distinct public path match.\n')
        await mkdir(join(shellFixture, 'SearchPages'), { recursive: true })
        for (let index = 1; index <= 28; index++) {
          const number = String(index).padStart(2, '0')
          await writeFile(
            join(shellFixture, 'SearchPages', `Match ${number}.md`),
            `needle body scrolling match ${number}.\n`,
          )
        }
        await writeFile(join(shellFixture, 'Assets', 'image.png'), Buffer.from([137, 80, 78, 71]))
        await writeFile(join(shellFixture, '.secrets.md'), 'hidden-sentinel-8f31\n')
        await writeFile(join(shellFixture, 'USER.local.md'), 'hidden-sentinel-8f31\n')
        await writeFile(join(shellFixture, '.env'), 'hidden-sentinel-8f31\n')
        await mkdir(join(shellFixture, 'node_modules'), { recursive: true })
        await writeFile(join(shellFixture, 'node_modules', 'Ignored.md'), 'hidden-sentinel-8f31\n')
        await writeFile(join(shellFixture, '.gitignore'), 'node_modules/\n')
        for (let index = 1; index <= 24; index++) {
          const number = String(index).padStart(2, '0')
          await writeFile(
            join(shellFixture, `Note ${number}.md`),
            index === 1 ? 'Public root fixture.\n' : `Public note ${number}.\n`,
          )
        }
        const ownedNotePaths = [
          ...Array.from(
            { length: 24 },
            (_, index) => `Note ${String(index + 1).padStart(2, '0')}.md`,
          ),
          ...Object.keys(relocationFixtures),
          'Assets/image.png',
          'Projects/nested.md',
          'created root.md',
          'Empty/nested note.md',
          'overlay note.md',
          'Editing.md',
          'Suspension.md',
          'Searchable.md',
          'PathOnly.md',
          ...Array.from(
            { length: 28 },
            (_, index) => `SearchPages/Match ${String(index + 1).padStart(2, '0')}.md`,
          ),
          '.secrets.md',
          'USER.local.md',
          '.env',
          'node_modules/Ignored.md',
          'README.md',
          'main.md',
          'selected.md',
          '.gitignore',
        ]
        const ownedNoteHashes = async () =>
          Object.fromEntries(
            (
              await Promise.all(
                ownedNotePaths.map(async (path) => {
                  try {
                    return [
                      path,
                      createHash('sha256')
                        .update(await readFile(join(shellFixture, path)))
                        .digest('hex'),
                    ]
                  } catch (error) {
                    if (
                      error.code === 'ENOENT' &&
                      [
                        'created root.md',
                        'Empty/nested note.md',
                        'overlay note.md',
                        ...Object.keys(relocationFixtures),
                      ].includes(path)
                    )
                      return null
                    throw error
                  }
                }),
              )
            ).filter(Boolean),
          )
        const notesBeforeBrowsing = await ownedNoteHashes()
        await command('git', ['init', '--initial-branch=main'], {
          cwd: shellFixture,
          env: gitEnv,
          drainProcessGroup: true,
        })
        await command('git', ['remote', 'add', '-t', 'main', 'origin', shellSyncEndpoint], {
          cwd: shellFixture,
          env: gitEnv,
          drainProcessGroup: true,
        })
        await command('git', ['add', '.'], {
          cwd: shellFixture,
          env: gitEnv,
          drainProcessGroup: true,
        })
        await command('git', ['commit', '-m', 'fixture checkout'], {
          cwd: shellFixture,
          env: gitEnv,
          drainProcessGroup: true,
        })
        await command('git', ['update-ref', 'refs/remotes/origin/main', 'HEAD'], {
          cwd: shellFixture,
          env: gitEnv,
          drainProcessGroup: true,
        })
        await command('git', ['branch', '--set-upstream-to=origin/main', 'main'], {
          cwd: shellFixture,
          env: gitEnv,
          drainProcessGroup: true,
        })
        projectRoot = join(buildRoot, 'ui-project')
        project = join(projectRoot, 'ShellAcceptance.xcodeproj')
        await mkdir(projectRoot)
        const swift = (
          await readFile(fileURLToPath(new URL('./shell-ui-tests.swift', import.meta.url)), 'utf8')
        ).replace(
          'ProcessInfo.processInfo.environment["HOLI_MOBILE_SHELL_FIXTURE_RUN_ID"] ?? ""',
          `"${runId}"`,
        )
        await writeFile(join(projectRoot, 'ShellAcceptanceTests.swift'), swift)
        const ruby = `require 'xcodeproj'\np= Xcodeproj::Project.new('ShellAcceptance.xcodeproj')\nt=p.new_target(:ui_test_bundle, 'ShellAcceptance', :ios, '26.0')\nt.build_configurations.each { |c| c.build_settings['SWIFT_VERSION']='5.0'; c.build_settings['GENERATE_INFOPLIST_FILE']='YES'; c.build_settings['CODE_SIGN_IDENTITY']='-'; c.build_settings['CODE_SIGN_STYLE']='Manual'; c.build_settings['DEVELOPMENT_TEAM']=''; c.build_settings['IPHONEOS_DEPLOYMENT_TARGET']='26.0'; c.build_settings['PRODUCT_BUNDLE_IDENTIFIER']='ai.syv.holi.shell-acceptance' }\nf=p.new_file('ShellAcceptanceTests.swift'); t.source_build_phase.add_file_reference(f)\ns=Xcodeproj::XCScheme.new; s.add_build_target(t); s.add_test_target(t); s.test_action.build_configuration='Debug'; s.save_as(Dir.pwd, 'ShellAcceptance')\np.save\n`
        await writeFile(join(projectRoot, 'generate.rb'), ruby)
        await command('ruby', ['generate.rb'], { cwd: projectRoot, drainProcessGroup: true })
        let partialEvidence
        const snapshotStage = async (stage) => {
          try {
            assert.ok((await lstat(stage)).isDirectory())
          } catch (error) {
            if (error.code === 'ENOENT') return null
            throw error
          }
          const hash = createHash('sha256')
          for (const name of (await readdir(stage, { recursive: true })).sort()) {
            const path = join(stage, name)
            const info = await lstat(path)
            assert.ok(info.isFile() || info.isDirectory())
            hash.update(name)
            if (info.isFile()) hash.update(await readFile(path))
          }
          return hash.digest('hex')
        }
        const acquiredVaults = new Set()
        const otherVaultNotes = {
          vault: ['main.md', 'selected.md'],
          partial: ['main.md'],
          missing: ['main.md'],
          cancel: ['main.md'],
        }
        const offlineVaultSnapshot = async () => ({
          shell: {
            notes: await ownedNoteHashes(),
            identity: await readFile(join(shellFixture, '.git', 'holi-managed.json')),
          },
          ...Object.fromEntries(
            (
              await Promise.all(
                Object.entries(otherVaultNotes)
                  .filter(([name]) => acquiredVaults.has(name))
                  .map(async ([name, paths]) => {
                    const root = join(appData, 'vaults', 'fixture', name)
                    const notes = Object.fromEntries(
                      await Promise.all(
                        paths.map(async (path) => [
                          path,
                          createHash('sha256')
                            .update(await readFile(join(root, path)))
                            .digest('hex'),
                        ]),
                      ),
                    )
                    return [
                      name,
                      { notes, identity: await readFile(join(root, '.git', 'holi-managed.json')) },
                    ]
                  }),
              )
            ).filter(([, value]) => value !== null),
          ),
        })
        const offlineAssertion = async () => {
          assert.equal(fixture.available, false)
          assert.equal(fixture.requests.length, offlineRequestCount)
          await assert.rejects(lstat(join(appData, `shell-unexpected-network-${runId}.txt`)), {
            code: 'ENOENT',
          })
          assert.deepEqual(await offlineVaultSnapshot(), offlineSnapshot)
        }
        const vaultByteSnapshot = async () => {
          const bytes = {}
          const walk = async (directory, prefix = '') => {
            for (const entry of await readdir(directory, { withFileTypes: true })) {
              if (!prefix && entry.name === '.git') continue
              const path = `${prefix}${entry.name}`
              assert.ok(!entry.isSymbolicLink(), 'Unexpected fixture symlink')
              if (entry.isDirectory()) await walk(join(directory, entry.name), `${path}/`)
              else {
                assert.ok(entry.isFile(), 'Unexpected fixture file kind')
                bytes[path] = createHash('sha256')
                  .update(await readFile(join(directory, entry.name)))
                  .digest('hex')
              }
            }
          }
          await walk(shellFixture)
          return bytes
        }
        let relocationBefore
        let retainedExpectedParents
        let summaryBefore
        let offlineSnapshot
        let offlineRequestCount
        const phases = [
          {
            name: 'phase-0-default-launch',
            tests: ['testDefaultLaunchIsShell'],
          },
          {
            name: 'phase-0-picker-recovery-states',
            tests: ['testPickerRecoveryStates'],
          },
          {
            name: 'phase-1-shell-and-picker',
            tests: [
              'testWaitingAndCancel',
              'testTransientErrorCanRetryAndCredentialPersists',
              'testOfflineVaultStatusRemainsVisible',
            ],
          },
          {
            name: 'phase-2-picker-acquisition',
            tests: ['testPickerAcquiresPagedRepositoryAndBranch'],
            after: async () => {
              const checkout = join(appData, 'vaults', 'fixture', 'vault')
              assert.equal(await realpath(checkout), checkout)
              assert.equal(
                await fixture.git(checkout, 'symbolic-ref', '--short', 'HEAD'),
                'review/mobile',
              )
              assert.equal(
                await readFile(join(checkout, 'selected.md'), 'utf8'),
                'selected branch bytes\n',
              )
              assert.equal(
                await fixture.git(checkout, 'config', '--get', 'remote.origin.url'),
                fixture.endpoint,
              )
              const identity = JSON.parse(
                await readFile(join(checkout, '.git', 'holi-managed.json'), 'utf8'),
              )
              assert.equal(identity.remote, 'fixture/vault')
              acquiredVaults.add('vault')
              assert.equal(identity.branch, 'review/mobile')
              assert.equal(identity.endpoint, fixture.endpoint)
              assert.match(identity.nativeId, /^[0-9a-f-]{36}$/i)
              await receipt('acquired-checkout.json', {
                remote: identity.remote,
                branch: identity.branch,
                nativeId: identity.nativeId,
                branchContentVerified: true,
                sandboxVerified: true,
              })
            },
          },
          {
            name: 'phase-3-partial-pack-recovery',
            tests: ['testPartialPackFailurePreservesSavedVaultForRetry'],
            after: async () => {
              const failedRequest = fixture.requests.find(
                (item) =>
                  item.path === '/fixture/partial.git/git-upload-pack' && item.authenticated,
              )
              assert.ok(failedRequest, 'Truncated pack did not reach native clone transport')
              const target = join(appData, 'vaults', 'fixture', 'partial')
              await assert.rejects(realpath(target), { code: 'ENOENT' })
              const parent = join(appData, 'vaults', 'fixture')
              const stagedNames = (await readdir(parent)).filter((name) =>
                name.startsWith('.holi-acquire-'),
              )
              const stagedRecords = await Promise.all(
                stagedNames.map(async (name) => {
                  const record = JSON.parse(
                    await readFile(join(parent, name, '.holi-acquisition.json'), 'utf8'),
                  )
                  return { record }
                }),
              )
              const retained = stagedRecords.find(
                ({ record }) => record.remote === 'fixture/partial' && record.branch === 'main',
              )
              assert.ok(retained, 'Partial-pack acquisition receipt was not retained')
              assert.equal(retained.record.phase, 'prepared')
              partialEvidence = {
                stage: retained.record.stage,
                receiptPath: join(retained.record.container, '.holi-acquisition.json'),
                receipt: await readFile(join(retained.record.container, '.holi-acquisition.json')),
                hash: await snapshotStage(retained.record.stage),
              }
              await receipt('partial-pack-failure.json', {
                authenticatedUploadPack: true,
                checkoutPublished: false,
                acquisitionReceiptRetained: true,
                stagePresent: partialEvidence.hash !== null,
              })
              fixture.setTransport('fixture/partial', 'normal')
            },
          },
          {
            name: 'phase-3b-partial-pack-retry',
            tests: ['testPartialPackAcquisitionSucceedsAfterRetry'],
            after: async () => {
              const checkout = join(appData, 'vaults', 'fixture', 'partial')
              assert.equal(await realpath(checkout), checkout)
              assert.equal(await fixture.git(checkout, 'symbolic-ref', '--short', 'HEAD'), 'main')
              assert.equal(await readFile(join(checkout, 'main.md'), 'utf8'), 'main branch bytes\n')
              const identity = JSON.parse(
                await readFile(join(checkout, '.git', 'holi-managed.json'), 'utf8'),
              )
              assert.equal(identity.remote, 'fixture/partial')
              acquiredVaults.add('partial')
              assert.equal(identity.branch, 'main')
              assert.equal(identity.endpoint, partialEndpoint)
              assert.match(identity.nativeId, /^[0-9a-f-]{36}$/i)
              assert.deepEqual(await readFile(partialEvidence.receiptPath), partialEvidence.receipt)
              assert.equal(await snapshotStage(partialEvidence.stage), partialEvidence.hash)
              await receipt('partial-pack-retry.json', {
                remote: identity.remote,
                branch: identity.branch,
                nativeId: identity.nativeId,
                retainedStageUnchanged: true,
                branchContentVerified: true,
              })
            },
          },
          {
            name: 'phase-4-missing-branch',
            tests: ['testMissingBranchAcquisitionPreservesSavedVault'],
            after: async () => {
              const checkout = join(appData, 'vaults', 'fixture', 'missing')
              assert.equal(await realpath(checkout), checkout)
              assert.equal(await fixture.git(checkout, 'symbolic-ref', '--short', 'HEAD'), 'main')
              assert.equal(await readFile(join(checkout, 'main.md'), 'utf8'), 'main branch bytes\n')
              assert.equal(
                await fixture.git(checkout, 'config', '--get', 'remote.origin.url'),
                missingEndpoint,
              )
              const identity = JSON.parse(
                await readFile(join(checkout, '.git', 'holi-managed.json'), 'utf8'),
              )
              assert.equal(identity.remote, 'fixture/missing')
              acquiredVaults.add('missing')
              assert.equal(identity.branch, 'main')
              assert.equal(identity.endpoint, missingEndpoint)
              assert.match(identity.nativeId, /^[0-9a-f-]{36}$/i)
              const parent = join(appData, 'vaults', 'fixture')
              const receipts = (await readdir(parent)).filter((name) =>
                name.startsWith('.holi-acquire-'),
              )
              const receiptRecords = await Promise.all(
                receipts.map(async (name) =>
                  JSON.parse(await readFile(join(parent, name, '.holi-acquisition.json'), 'utf8')),
                ),
              )
              const retained = receiptRecords.find(
                (record) =>
                  record.remote === 'fixture/missing' && record.branch === 'missing/mobile',
              )
              assert.ok(retained, 'Missing-branch acquisition receipt was not preserved')
              assert.equal(retained.phase, 'prepared')
              assert.equal(await realpath(retained.stage), retained.stage)
              await receipt('missing-branch-recovery.json', {
                remote: identity.remote,
                branch: identity.branch,
                nativeId: identity.nativeId,
                branchContentVerified: true,
                sandboxVerified: true,
              })
            },
          },
          {
            name: 'phase-4-native-acquisition-cancellation',
            tests: ['testCancelsNativeAcquisitionAndReopensSavedVault'],
            before: async () => fixture.setTransport('fixture/cancel', 'stall-advertisement'),
            after: async () => {
              const request = fixture.requests.find(
                (item) => item.path === '/fixture/cancel.git/info/refs' && item.authenticated,
              )
              assert.ok(request, 'Cancellation did not reach the authenticated fixture endpoint')
              const closedDeadline = Date.now() + 5000
              while (!request.closed && Date.now() < closedDeadline)
                await sleep(25, undefined, { signal })
              assert.equal(request.closed, true, 'Cancelled fixture request remained open')
              const publication = join(appData, 'vaults', 'fixture', 'cancel')
              await assert.rejects(realpath(publication), { code: 'ENOENT' })
              const parent = join(appData, 'vaults', 'fixture')
              const records = await Promise.all(
                (await readdir(parent))
                  .filter((name) => name.startsWith('.holi-acquire-'))
                  .map(async (name) =>
                    JSON.parse(
                      await readFile(join(parent, name, '.holi-acquisition.json'), 'utf8'),
                    ),
                  ),
              )
              const retained = records.find(
                (record) => record.remote === 'fixture/cancel' && record.branch === 'main',
              )
              assert.ok(retained)
              assert.equal(retained.phase, 'prepared')
              const retainedStagePresent = (await snapshotStage(retained.stage)) !== null
              await receipt('phase-3-cancellation-receipt.json', {
                phase: 'phase-3-native-acquisition-cancellation',
                request: {
                  path: request.path,
                  method: request.method,
                  authenticated: true,
                  closed: true,
                },
                published: false,
                acquisitionReceiptRetained: true,
                retainedStagePresent,
              })
            },
          },
          {
            name: 'phase-6-cancelled-acquisition-retry',
            tests: ['testCancelledAcquisitionCanRetry'],
            before: async () => fixture.setTransport('fixture/cancel', 'normal'),
            after: async () => {
              const checkout = join(appData, 'vaults', 'fixture', 'cancel')
              assert.equal(await realpath(checkout), checkout)
              assert.equal(await fixture.git(checkout, 'symbolic-ref', '--short', 'HEAD'), 'main')
              assert.equal(await readFile(join(checkout, 'main.md'), 'utf8'), 'main branch bytes\n')
              const identity = JSON.parse(
                await readFile(join(checkout, '.git', 'holi-managed.json'), 'utf8'),
              )
              assert.equal(identity.remote, 'fixture/cancel')
              acquiredVaults.add('cancel')
              assert.equal(identity.branch, 'main')
              assert.equal(identity.endpoint, cancelEndpoint)
              await receipt('cancellation-retry.json', {
                remote: identity.remote,
                branch: identity.branch,
                branchContentVerified: true,
              })
            },
          },
          {
            name: 'phase-7a-native-notes-browser',
            tests: [
              'testNativeNotesBrowserReadsNestedNotesAndPreservesNavigationContext',
              'testNativeNotesEmptyFolderAndRecoverableReadFailure',
            ],
            before: async () => {
              offlineSnapshot = await offlineVaultSnapshot()
              offlineRequestCount = fixture.requests.length
              await fixture.offline()
            },
            after: async () => {
              await offlineAssertion()
              const notesAfterBrowsing = await ownedNoteHashes()
              assert.deepEqual(notesAfterBrowsing, notesBeforeBrowsing)
              await receipt('native-notes-browser.json', {
                ownedNotePaths,
                hashesBeforeBrowsing: notesBeforeBrowsing,
                hashesAfterBrowsing: notesAfterBrowsing,
                unchanged: true,
              })
            },
          },
          {
            name: 'phase-7-offline-remembered-vaults',
            tests: ['testReopensAndSwitchesRememberedVaultsOffline'],
            before: async () => {
              offlineSnapshot = await offlineVaultSnapshot()
              offlineRequestCount = fixture.requests.length
              await fixture.offline()
            },
            after: offlineAssertion,
          },
          {
            name: 'phase-8-native-notes-navigation',
            tests: [
              'testNativeNotesOverlaysRestoreNestedSourceAndRowTarget',
              'testNativeNotesFailedSwitchPreservesSourceAndSuccessfulSwitchClearsHistory',
              'testNativeNotesDynamicTypePreservesReachableRowsAndControls',
            ],
            before: async () => {
              offlineSnapshot = await offlineVaultSnapshot()
              offlineRequestCount = fixture.requests.length
              await fixture.offline()
            },
            after: offlineAssertion,
          },
          {
            name: 'phase-9-native-notes-delayed-read',
            tests: ['testNativeNotesDelayedReadCannotPublishAfterSwitch'],
            before: async () => {
              offlineSnapshot = await offlineVaultSnapshot()
              offlineRequestCount = fixture.requests.length
              await fixture.offline()
            },
            after: async () => {
              await offlineAssertion()
              assert.equal(
                await readFile(join(appData, `shell-delayed-read-${runId}.txt`), 'utf8'),
                'completed',
              )
              await receipt('native-notes-delayed-read.json', {
                realStorageReadCompletedAfterSwitch: true,
              })
            },
          },
          {
            name: 'phase-11-native-notes-search',
            tests: [
              'testNativeNotesSearchMatchesPathAndBodyAndRestoresContext',
              'testNativeNotesSearchDynamicTypeKeepsResultsReachable',
              'testNativeNotesSearchNavigationRetryPreservesContext',
              'testNativeNotesSearchRetryAndDelayedCompletionDrain',
            ],
            before: async () => {
              offlineSnapshot = await offlineVaultSnapshot()
              offlineRequestCount = fixture.requests.length
              await fixture.offline()
            },
            after: async () => {
              await offlineAssertion()
              assert.equal(
                await readFile(join(appData, `shell-search-delayed-read-${runId}.txt`), 'utf8'),
                'completed',
              )
              await receipt('native-notes-search.json', {
                searchedFiles: ownedNotePaths.filter(
                  (path) =>
                    path === 'Searchable.md' ||
                    path === 'PathOnly.md' ||
                    path.startsWith('SearchPages/') ||
                    path === '.secrets.md' ||
                    path === 'USER.local.md' ||
                    path === '.env' ||
                    path === 'node_modules/Ignored.md',
                ),
                delayedStorageReadCompleted: true,
                vaults: Object.keys(offlineSnapshot),
                noteHashesUnchanged: true,
                networkRequests: 0,
              })
            },
          },
          {
            name: 'phase-13-native-notes-creation',
            tests: [
              'testNativeNotesCreationAndRestart',
              'testNativeNotesCreationCompletionSurvivesSettings',
              'testNativeNotesCreationDynamicTypeLandscape',
            ],
            before: async () => {
              offlineSnapshot = await offlineVaultSnapshot()
              offlineRequestCount = fixture.requests.length
              await fixture.offline()
            },
            after: async () => {
              const rootPath = 'created root.md'
              const nestedPath = 'Empty/nested note.md'
              const overlayPath = 'overlay note.md'
              const rootBytes = Buffer.from('root note body')
              const nestedBytes = Buffer.from('nested note body')
              const overlayBytes = Buffer.alloc(0)
              assert.deepEqual(await readFile(join(shellFixture, rootPath)), rootBytes)
              assert.deepEqual(await readFile(join(shellFixture, nestedPath)), nestedBytes)
              assert.deepEqual(
                await readFile(join(shellFixture, 'Note 01.md')),
                Buffer.from('Public root fixture.\n'),
              )
              const newFiles = await command(
                'git',
                ['ls-files', '--others', '--exclude-standard', '-z'],
                { cwd: shellFixture, drainProcessGroup: true },
              )
              assert.deepEqual(
                newFiles.split('\0').filter(Boolean).sort(),
                [rootPath, nestedPath, overlayPath].sort(),
              )
              assert.deepEqual(await readFile(join(shellFixture, overlayPath)), overlayBytes)
              for (const [path, bytes] of [
                [rootPath, rootBytes],
                [nestedPath, nestedBytes],
                [overlayPath, overlayBytes],
              ]) {
                offlineSnapshot.shell.notes[path] = createHash('sha256').update(bytes).digest('hex')
              }
              await offlineAssertion()
              await receipt('native-notes-creation.json', {
                sourceHead: provenance.sourceHead,
                binaryHash: provenance.binaryHash,
                bundleHash: provenance.bundleHash,
                created: [
                  { path: rootPath, savedBytes: rootBytes.toString('utf8') },
                  { path: nestedPath, savedBytes: nestedBytes.toString('utf8') },
                  { path: overlayPath, savedBytes: overlayBytes.toString('utf8') },
                ],
                cancellationLeavesNoFile: true,
                invalidPathRetainedNameAndError: true,
                collisionRetainedNameAndError: true,
                collisionTargetUnchanged: true,
                restartAndResumeVerified: true,
                reopenedNotesHaveNoKeyboard: true,
                settingsOverlayCreationCompletionVerified: true,
                landscapeDynamicTypeInvalidPathRetained: true,
                networkRequests: 0,
              })
            },
          },
          {
            name: 'phase-12-native-notes-editing',
            tests: ['testNativeNotesEditingFaultRetrySwitchAndRestart'],
            before: async () => {
              offlineSnapshot = await offlineVaultSnapshot()
              offlineRequestCount = fixture.requests.length
              await fixture.offline()
            },
            after: async () => {
              const actual = await readFile(join(shellFixture, 'Editing.md'))
              assert.deepEqual(
                actual,
                Buffer.from(
                  '\uFEFF---\r\ntitle: Kept\r\n---\r\nOriginal [link](Note%2002.md)\r\nliteral \\r stays\nEdited native body \\r',
                ),
              )
              offlineSnapshot.shell.notes['Editing.md'] = createHash('sha256')
                .update(actual)
                .digest('hex')
              const suspended = await readFile(join(shellFixture, 'Suspension.md'))
              assert.deepEqual(suspended, Buffer.from('Suspended native body'))
              offlineSnapshot.shell.notes['Suspension.md'] = createHash('sha256')
                .update(suspended)
                .digest('hex')
              await offlineAssertion()
              assert.deepEqual(
                await readFile(join(shellFixture, 'Note 01.md')),
                Buffer.from('Public root fixture.\n'),
              )
              await receipt('native-notes-editing.json', {
                sourceHead: provenance.sourceHead,
                binaryHash: provenance.binaryHash,
                bundleHash: provenance.bundleHash,
                source: {
                  path: 'Editing.md',
                  preservedFrontmatterAndLineEndings: true,
                  bytesAfter: actual.length,
                },
                savedBytes: actual.toString('utf8'),
                suspension: {
                  path: 'Suspension.md',
                  bytesBefore: 0,
                  savedBytes: suspended.toString('utf8'),
                },
                retryAndRestartVerified: true,
                unsavedRestartVerified: true,
                switchRetained: true,
                networkRequests: 0,
              })
            },
          },
          {
            name: 'phase-10-native-notes-metadata',
            tests: [
              'testNativeNotesCollectionsPersistOfflineAndSeparateSamePathAcrossVaults',
              'testNativeNotesMetadataFaultsKeepSourceAndRetryPersists',
            ],
            before: async () => {
              offlineSnapshot = await offlineVaultSnapshot()
              offlineRequestCount = fixture.requests.length
              await fixture.offline()
            },
            after: async () => {
              await offlineAssertion()
              await receipt('native-notes-offline.json', {
                vaults: Object.keys(offlineSnapshot),
                noteHashesUnchanged: true,
                managedIdentitiesUnchanged: true,
                networkRequests: 0,
              })
            },
          },
          {
            name: 'phase-15-native-note-summary',
            tests: [
              'testNativeNoteSummaryExplicitDeterministicLifecycleAndInvalidation',
              'testNativeNoteSummaryLargestTypeLandscapeKeepsControlsAndEditorReachable',
              'testNativeNoteSummarySimulatorUnavailableRefusal',
            ],
            before: async () => {
              offlineSnapshot = await offlineVaultSnapshot()
              offlineRequestCount = fixture.requests.length
              await fixture.offline()
              summaryBefore = await vaultByteSnapshot()
            },
            after: async () => {
              const actual = await vaultByteSnapshot()
              const mutationPaths = validateNoteMutations(summaryBefore, actual, {})
              await offlineAssertion()
              assert.deepEqual(await ownedNoteHashes(), offlineSnapshot.shell.notes)
              const deterministicEvidence = JSON.parse(
                await readFile(
                  join(appData, `shell-note-summary-notes-summary-deterministic-${runId}.txt`),
                  'utf8',
                ),
              )
              assert.equal(deterministicEvidence.filter(({ event }) => event === 'start').length, 6)
              assert.equal(
                deterministicEvidence.filter(({ event }) => event === 'cancel').length,
                5,
              )
              const largeEvidence = JSON.parse(
                await readFile(
                  join(
                    appData,
                    `shell-note-summary-notes-summary-deterministic-large-${runId}.txt`,
                  ),
                  'utf8',
                ),
              )
              assert.equal(largeEvidence.filter(({ event }) => event === 'start').length, 2)
              assert.equal(largeEvidence.filter(({ event }) => event === 'cancel').length, 1)
              const nativeEvidence = JSON.parse(
                await readFile(
                  join(appData, `shell-note-summary-notes-summary-native-${runId}.txt`),
                  'utf8',
                ),
              )
              const availability = nativeEvidence.find(
                ({ event }) => event === 'availability-probe',
              )?.detail
              assert.ok(availability)
              const bridgeRequests = nativeEvidence.filter(
                ({ event }) => event === 'native-request-start',
              ).length
              if (availability === 'available') {
                assert.equal(bridgeRequests, 1)
                assert.ok(
                  nativeEvidence.some(
                    ({ event, detail }) =>
                      event === 'native-error' && detail === 'simulator-inference-unavailable',
                  ),
                )
              } else {
                assert.equal(bridgeRequests, 0)
                assert.notEqual(availability, 'unknown')
              }
              assert.ok(
                nativeEvidence.every(
                  ({ event }) => event !== 'native-snapshot' && event !== 'native-complete',
                ),
              )
              await receipt('native-note-summary.json', {
                sourceHead: provenance.sourceHead,
                binaryHash: provenance.binaryHash,
                bundleHash: provenance.bundleHash,
                deterministicFixture: 'Simulated summary; no model generation',
                nativeBridge: 'availability and simulator refusal only; no model inference',
                availability,
                bridgeRequests,
                noteHashesUnchanged: true,
                mutationPaths,
                networkRequests: 0,
              })
            },
          },
          {
            name: 'phase-16-native-note-explanation',
            tests: [
              'testNativeNoteAgentProposalRequiresApprovalAndSavesDraft',
              'testNativeAskAboutVaultShowsRetrievedSource',
              'testNativeNoteExplanationUsesExplicitSelectionOnly',
              'testNativeNoteExplanationLargestTypeLandscapeKeepsActionReachable',
              'testNativeNoteExplanationSimulatorUnavailableRefusal',
            ],
            before: async () => {
              offlineSnapshot = await offlineVaultSnapshot()
              offlineRequestCount = fixture.requests.length
              await fixture.offline()
              summaryBefore = await vaultByteSnapshot()
            },
            after: async () => {
              const actual = await vaultByteSnapshot()
              const expectedBytes = Buffer.from('Public root fixture.X\n')
              assert.equal(
                await readFile(join(appData, `shell-agent-bridge-${runId}.txt`), 'utf8'),
                'refused',
              )
              const agentBytes = Buffer.from('Public note 02.\n\nImproved fixture passage.')
              const mutationPaths = validateNoteMutations(summaryBefore, actual, {
                'Note 01.md': expectedBytes,
                'Note 02.md': agentBytes,
              })
              const expectedHashes = { ...offlineSnapshot.shell.notes }
              expectedHashes['Note 01.md'] = createHash('sha256')
                .update(expectedBytes)
                .digest('hex')
              expectedHashes['Note 02.md'] = createHash('sha256').update(agentBytes).digest('hex')
              offlineSnapshot.shell.notes = expectedHashes
              await offlineAssertion()
              assert.deepEqual(await readFile(join(shellFixture, 'Note 01.md')), expectedBytes)
              assert.deepEqual(await readFile(join(shellFixture, 'Note 02.md')), agentBytes)
              assert.deepEqual(await ownedNoteHashes(), expectedHashes)
              await receipt('native-note-explanation.json', {
                sourceHead: provenance.sourceHead,
                binaryHash: provenance.binaryHash,
                bundleHash: provenance.bundleHash,
                deterministicFixture: 'Injected explanation and proposed edit; no model inference',
                approvedEdit: { path: 'Note 02.md', savedBytes: agentBytes.toString('utf8') },
                bridge: 'Native blank prompt refused on the main thread',
                noteHashesChangedOnlyForExpectedEditorMutation: true,
                expectedMutation: {
                  path: 'Note 01.md',
                  savedBytes: expectedBytes.toString('utf8'),
                },
                mutationPaths,
                networkRequests: 0,
              })
            },
          },
          {
            name: 'phase-14-native-note-relocation',
            tests: [
              'testNativeNoteRelocationCreationRenameNestedAndRoot',
              'testNativeNoteRelocationLinksSearchAndBackContext',
              'testNativeNoteRelocationRefusalsRetainFormAndDraft',
              'testNativeNoteRelocationMetadataOnlyRecoveryAndRestart',
              'testNativeNoteRelocationPendingRecoveryProtectsFavouriteAcrossRestart',
              'testNativeNoteRelocationCompletionCoveredBySettingsAndSwitch',
              'testNativeNoteRelocationNavigationFailureAcknowledgesDurableResult',
              'testNativeNoteRelocationLargestTypeLandscapeKeyboard',
            ],
            before: async () => {
              await mkdir(join(shellFixture, 'Projects', 'Archive'), { recursive: true })
              await mkdir(join(shellFixture, 'A relocation pages'), { recursive: true })
              for (const [path, bytes] of Object.entries(relocationFixtures))
                await writeFile(join(shellFixture, path), bytes)
              offlineSnapshot = await offlineVaultSnapshot()
              offlineRequestCount = fixture.requests.length
              await fixture.offline()
              relocationBefore = await vaultByteSnapshot()
            },
            after: async () => {
              const mutations = {
                'Relocation renamed.md': Buffer.from('relocation created body'),
                'Relocate.md': null,
                'Projects/Archive/Relocated.md': Buffer.from(
                  '\uFEFF---\r\ntitle: Unchanged title\r\n---\r\nrelocation needle [asset](../../Assets/image.png)\r\n[self](Relocated.md)\r\n',
                ),
                'Relocation backlinks.md': Buffer.from(
                  '[inline](Projects/Archive/Relocated.md#heading)\n[[Projects/Archive/Relocated.md|Wiki label]]\n[reference][target]\n\n[target]: Projects/Archive/Relocated.md "Kept"\n![asset](Assets/image.png)\n`[literal](Relocate.md)`\n',
                ),
                'Focus rename.md': null,
                'Z focus renamed.md': Buffer.from('Focus body.\n'),
                'Move away.md': null,
                'Projects/Archive/Move away.md': Buffer.from('Move-away body.\n'),
                'Stale move.md': Buffer.from('Externally changed stale body.\n'),
                'Refused.md': Buffer.from('Refused body.\nretained'),
                'Metadata move.md': null,
                'Metadata moved.md': Buffer.from('Metadata body.\n'),
                'Pending metadata move.md': null,
                'Metadata pending.md': Buffer.from(
                  'Metadata body.\nEdited while recovery is pending',
                ),
                'Overlay move.md': null,
                'Overlay moved.md': Buffer.from('Overlay body.\n'),
                'Navigation move.md': null,
                'Navigation moved.md': Buffer.from('Navigation body.\n'),
              }
              const paths = validateNoteMutations(
                relocationBefore,
                await vaultByteSnapshot(),
                mutations,
              )
              offlineSnapshot.shell.notes = await ownedNoteHashes()
              await offlineAssertion()
              assert.equal(
                await readFile(join(appData, `shell-move-completion-overlay-${runId}.txt`), 'utf8'),
                'settings-arrived',
              )
              const metadataPublications = JSON.parse(
                await readFile(
                  join(appData, `shell-move-publications-notes-move-metadata-once-${runId}.txt`),
                  'utf8',
                ),
              )
              assert.deepEqual(metadataPublications, [
                { from: 'Metadata move.md', to: 'Metadata moved.md' },
              ])
              const pendingPublications = JSON.parse(
                await readFile(
                  join(
                    appData,
                    `shell-move-publications-notes-move-metadata-pending-once-${runId}.txt`,
                  ),
                  'utf8',
                ),
              )
              assert.deepEqual(pendingPublications, [
                { from: 'Pending metadata move.md', to: 'Metadata pending.md' },
              ])
              const focus = JSON.parse(
                await readFile(
                  join(appData, `shell-native-focus-notes-move-focus-${runId}.txt`),
                  'utf8',
                ),
              )
              const focusTargets = validateNativeFocus(focus, [
                'note-location',
                'notes-search-result-Relocated.md',
                'notes-search-result-Projects/Archive/Relocated.md',
                'note-Z focus renamed.md',
                'notes-refresh',
              ])
              await receipt('native-note-relocation.json', {
                sourceHead: provenance.sourceHead,
                binaryHash: provenance.binaryHash,
                bundleHash: provenance.bundleHash,
                exactMutationPaths: paths,
                sourceAbsenceAndExpectedBytesVerified: true,
                metadataOnlyRecoveryVerified: true,
                focusTargets,
                focusObservations: focus,
                networkRequests: 0,
              })
            },
          },
          {
            name: 'phase-17a-mobile-sync-offline-restart',
            tests: ['testOfflineEditSurvivesRestartAsPendingSync'],
            before: async () => fixture.offline(),
            after: async () => {
              assert.equal(
                await readFile(join(appData, 'vaults', 'fixture', 'vault', 'selected.md'), 'utf8'),
                'selected branch bytes\n123',
              )
              assert.equal(
                await fixture.git(fixture.bare, 'show', 'refs/heads/main:main.md'),
                'main branch bytes',
              )
              assert.equal(
                await fixture.git(fixture.bare, 'show', 'refs/heads/review/mobile:selected.md'),
                'selected branch bytes',
              )
              await receipt('mobile-sync-offline-restart.json', {
                localEditRetained: true,
                remoteUnchanged: true,
                sourceHead: provenance.sourceHead,
              })
              if (upgradeEnabled) {
                const checkout = join(appData, 'vaults', 'fixture', 'vault')
                const offlineData = {
                  selected: await readFile(join(checkout, 'selected.md')),
                  managedIdentity: await readFile(join(checkout, '.git', 'holi-managed.json')),
                }
                await mkdir(join(buildRoot, 'upgrade-build'), { mode: 0o700 })
                const secondApp = await buildCredentialApp({
                  root: join(buildRoot, 'upgrade-build'),
                  sourceHead: provenance.sourceHead,
                  command,
                  receipts,
                  signal,
                  release: true,
                  buildNumber: 2,
                })
                const secondInfo = JSON.parse(
                  await command(
                    '/usr/bin/plutil',
                    ['-convert', 'json', '-o', '-', join(secondApp, 'Info.plist')],
                    { drainProcessGroup: true },
                  ),
                )
                const secondBuild = validateCredentialBuildIdentity(secondInfo, bundleId)
                assert.equal(Number(secondBuild.build), 2)
                await command('xcrun', ['simctl', 'install', simulator, secondApp], {
                  drainProcessGroup: true,
                })
                const installed = await command(
                  'xcrun',
                  ['simctl', 'get_app_container', simulator, bundleId, 'app'],
                  { drainProcessGroup: true },
                )
                const installedInfo = JSON.parse(
                  await command(
                    '/usr/bin/plutil',
                    ['-convert', 'json', '-o', '-', join(installed, 'Info.plist')],
                    { drainProcessGroup: true },
                  ),
                )
                assert.deepEqual(
                  validateCredentialBuildIdentity(installedInfo, bundleId),
                  secondBuild,
                )
                appData = join(
                  await command(
                    'xcrun',
                    ['simctl', 'get_app_container', simulator, bundleId, 'data'],
                    { drainProcessGroup: true },
                  ),
                  'Documents',
                )
                const upgraded = join(appData, 'vaults', 'fixture', 'vault')
                assert.deepEqual(
                  await readFile(join(upgraded, 'selected.md')),
                  offlineData.selected,
                )
                assert.deepEqual(
                  await readFile(join(upgraded, '.git', 'holi-managed.json')),
                  offlineData.managedIdentity,
                )
                await receipt('release-upgrade-offline.json', {
                  bundleId,
                  firstBuild: provenance.builtApp.build,
                  secondBuild: secondBuild.build,
                  installedWithoutUninstall: true,
                  reseeded: false,
                  selectedBytesPreserved: true,
                  managedIdentityPreserved: true,
                  sourceHead,
                })
              }
            },
          },
          ...(upgradeEnabled
            ? [{ name: 'phase-17-upgraded-offline', tests: ['testUpgradedOfflineNote'] }]
            : []),
          {
            name: 'phase-17b-mobile-sync-reconnect-explicit',
            tests: ['testReconnectRequiresExplicitSyncAndPublishesSelectedNote'],
            before: async () => fixture.online(),
            after: async () => {
              assert.equal(
                (
                  await fixture.gitBytes(
                    fixture.bare,
                    'show',
                    'refs/heads/review/mobile:selected.md',
                  )
                ).toString(),
                'selected branch bytes\n123',
              )
              assert.equal(
                await fixture.git(fixture.bare, 'show', 'refs/heads/main:main.md'),
                'main branch bytes',
              )
              await receipt('mobile-sync-explicit-publication.json', {
                selectedNote: 'selected.md',
                exactBytesPublished: true,
                mainBranchNoteUnchanged: true,
              })
            },
          },
          {
            name: 'phase-18a-abort',
            tests: ['testRetainedAbort'],
            before: async () => {
              await prepareRetainedConflict('abort')
            },
            after: async () => {
              const checkout = join(appData, 'vaults', 'fixture', 'vault')
              assert.equal(await readFile(join(checkout, 'selected.md'), 'utf8'), 'Local text')
              assert.equal(
                await fixture.git(fixture.bare, 'show', 'refs/heads/review/mobile:selected.md'),
                'Incoming text',
              )
              assert.equal(
                await readFile(join(checkout, 'retained-unrelated.txt'), 'utf8'),
                'unrelated work',
              )
              assert.equal(await readFile(join(checkout, 'sibling.md'), 'utf8'), 'Local sibling')
              assert.equal(
                await fixture.git(fixture.bare, 'show', 'refs/heads/review/mobile:sibling.md'),
                'Incoming sibling',
              )
              await rm(join(checkout, 'retained-unrelated.txt'))
              await receipt('retained-abort.json', {
                localBytes: 'Local text',
                incomingBytes: 'Incoming text',
                unrelatedWorkPreserved: true,
              })
            },
          },
          {
            name: 'phase-18b-save',
            tests: ['testRetainedSave'],
            before: async () => {
              await prepareRetainedConflict('save')
              const checkout = join(appData, 'vaults', 'fixture', 'vault')
              retainedExpectedParents = [
                await fixture.git(checkout, 'rev-parse', 'HEAD'),
                await fixture.git(fixture.bare, 'rev-parse', 'refs/heads/review/mobile'),
              ]
            },
            after: async () => {
              const checkout = join(appData, 'vaults', 'fixture', 'vault')
              assert.equal(await readFile(join(checkout, 'selected.md'), 'utf8'), 'Local text123')
              assert.equal(await readFile(join(checkout, 'main.md'), 'utf8'), 'Changed result')
              assert.equal(
                await fixture.git(checkout, 'rev-parse', 'HEAD'),
                retainedExpectedParents[0],
              )
              assert.equal(
                await fixture.git(fixture.bare, 'show', 'refs/heads/review/mobile:selected.md'),
                'Incoming text',
              )
              await receipt('retained-save.json', {
                refusedBytes: 'Changed result',
                mergeRetained: true,
                remoteUnchanged: true,
              })
            },
          },
          {
            name: 'phase-18c-complete',
            tests: ['testRetainedComplete'],
            before: async () => {
              await fixture.online()
            },
            after: async () => {
              const checkout = join(appData, 'vaults', 'fixture', 'vault')
              assert.equal(await readFile(join(checkout, 'selected.md'), 'utf8'), 'Local text123')
              assert.equal(await readFile(join(checkout, 'main.md'), 'utf8'), 'Changed result')
              assert.equal(
                await fixture.git(fixture.bare, 'show', 'refs/heads/review/mobile:selected.md'),
                'Incoming text',
              )
              assert.deepEqual(
                await fixture.gitBytes(checkout, 'show', 'HEAD:selected.md'),
                Buffer.from('Local text123'),
              )
              assert.deepEqual(
                await fixture.gitBytes(checkout, 'show', 'HEAD:main.md'),
                Buffer.from('Changed result'),
              )
              assert.deepEqual(
                (await fixture.git(checkout, 'show', '-s', '--format=%P', 'HEAD')).split(' '),
                retainedExpectedParents,
              )
              await receipt('retained-complete.json', {
                exactCommittedBytes: 'Local text123',
                orderedParentsVerified: true,
                refusalAfterChangedResult: true,
                remoteUnchanged: true,
              })
            },
          },
        ]
        const prepareRetainedConflict = async (label) => {
          const checkout = join(appData, 'vaults', 'fixture', 'vault')
          await fixture.git(checkout, 'checkout', '--', 'selected.md')
          const addSibling = async (root, content) => {
            if (label !== 'abort') return
            await writeFile(join(root, 'sibling.md'), content)
            await fixture.git(root, 'add', 'sibling.md')
          }
          await addSibling(checkout, 'Base sibling')
          if (label === 'abort') await fixture.git(checkout, 'rm', 'selected.md')
          else {
            await writeFile(join(checkout, 'selected.md'), 'Base text')
            await fixture.git(checkout, 'add', 'selected.md')
          }
          await fixture.git(
            checkout,
            '-c',
            'user.name=Fixture',
            '-c',
            'user.email=fixture@example.invalid',
            'commit',
            '-m',
            `retained ${label} base`,
          )
          const base = await fixture.git(checkout, 'rev-parse', 'HEAD')
          await fixture.git(checkout, 'push', fixture.bare, '+HEAD:refs/heads/review/mobile')
          const peer = join(buildRoot, `retained-${label}-peer`)
          await fixture.git(buildRoot, 'clone', '--no-hardlinks', fixture.bare, peer)
          await fixture.git(peer, 'checkout', '-B', 'review/mobile', base)
          await addSibling(peer, 'Incoming sibling')
          await writeFile(join(peer, 'selected.md'), 'Incoming text')
          await fixture.git(peer, 'add', 'selected.md')
          await fixture.git(
            peer,
            '-c',
            'user.name=Fixture',
            '-c',
            'user.email=fixture@example.invalid',
            'commit',
            '-m',
            `retained ${label} incoming`,
          )
          await fixture.git(peer, 'push', fixture.bare, 'HEAD:refs/heads/review/mobile')
          await addSibling(checkout, 'Local sibling')
          await writeFile(join(checkout, 'selected.md'), 'Local text')
          await fixture.git(checkout, 'add', 'selected.md')
          await fixture.git(
            checkout,
            '-c',
            'user.name=Fixture',
            '-c',
            'user.email=fixture@example.invalid',
            'commit',
            '-m',
            `retained ${label} local`,
          )
        }
        const selectedPhases = selectedPhaseNames.length
          ? selectShellPhases(phases, selectedPhaseNames)
          : phases
        const selectedNames = new Set(selectedPhases.map(({ name }) => name))
        if (upgradeEnabled)
          assert.ok(
            selectedNames.has('phase-17-upgraded-offline') &&
              selectedNames.has('phase-17a-mobile-sync-offline-restart') &&
              selectedNames.has('phase-17b-mobile-sync-reconnect-explicit'),
            'Release upgrade verification requires phases 17a and 17b',
          )
        if (selectedNames.has('phase-3b-partial-pack-retry'))
          assert.ok(
            selectedNames.has('phase-3-partial-pack-recovery'),
            'Partial retry requires phase 3',
          )
        if (selectedNames.has('phase-6-cancelled-acquisition-retry'))
          assert.ok(
            selectedNames.has('phase-4-native-acquisition-cancellation'),
            'Cancellation retry requires phase 4',
          )
        if ([...selectedNames].some((name) => name.startsWith('phase-18')))
          assert.ok(
            selectedNames.has('phase-2-picker-acquisition'),
            'Retained merge phases require phase 2',
          )
        if (selectedNames.has('phase-18c-complete'))
          assert.ok(selectedNames.has('phase-18b-save'), 'Completion requires retained save')
        if (selectedNames.has('phase-17b-mobile-sync-reconnect-explicit'))
          assert.ok(
            selectedNames.has('phase-17a-mobile-sync-offline-restart'),
            'Explicit sync retry requires the offline restart phase',
          )
        if (
          [...selectedNames].some(
            (name) =>
              name.startsWith('phase-7') ||
              name.startsWith('phase-8') ||
              name.startsWith('phase-9') ||
              name.startsWith('phase-10') ||
              name.startsWith('phase-11') ||
              name.startsWith('phase-12') ||
              name.startsWith('phase-13') ||
              name.startsWith('phase-14') ||
              name.startsWith('phase-15') ||
              name.startsWith('phase-16') ||
              name.startsWith('phase-17'),
          )
        )
          assert.ok(
            selectedNames.has('phase-2-picker-acquisition'),
            'Native notes phases require phase 2',
          )
        expectedTests.push(...selectedPhases.flatMap(({ tests }) => tests))
        for (const phase of selectedPhases) {
          process.stdout.write(`PI_PROGRESS: Native shell ${phase.name} started\n`)
          await phase.before?.()
          const resultBundle = join(privateArtifacts, `${phase.name}.xcresult`)
          let phaseError
          const videoDir = join(privateArtifacts, `${phase.name}-video-captures`)
          const recordVideo =
            phase.name.startsWith('phase-16') ||
            phase.name.startsWith('phase-17') ||
            phase.name.startsWith('phase-18')
          if (recordVideo) await mkdir(videoDir, { mode: 0o700 })
          const video = join(videoDir, `${phase.name}.mp4`)
          const stopVideo = recordVideo
            ? await recordSimulatorVideo({ simulator, video, signal })
            : undefined
          try {
            await command(
              'xcodebuild',
              [
                '-project',
                project,
                '-scheme',
                'ShellAcceptance',
                '-destination',
                `id=${simulator}`,
                '-resultBundlePath',
                resultBundle,
                '-derivedDataPath',
                join(buildRoot, 'ui-derived'),
                'CODE_SIGNING_ALLOWED=YES',
                'CODE_SIGNING_REQUIRED=YES',
                'CODE_SIGN_IDENTITY=-',
                'CODE_SIGN_STYLE=Manual',
                'DEVELOPMENT_TEAM=',
                'PROVISIONING_PROFILE=',
                'test',
                ...phase.tests.flatMap((test) => [
                  '-only-testing:ShellAcceptance/HoliShellAcceptance/' + test,
                ]),
              ],
              {
                cwd: repository,
                drainProcessGroup: true,
                timeout: Number(process.env.HOLI_IOS_PHASE_TIMEOUT_MS ?? 60 * 60_000),
                outputLimit: 256 * 1024,
              },
            )
          } catch (error) {
            phaseError = error
          } finally {
            await stopVideo?.()
          }
          if (
            phase.name === 'phase-15-native-note-summary' ||
            phase.name === 'phase-16-native-note-explanation'
          )
            for (const mode of [
              'notes-summary-deterministic',
              'notes-summary-deterministic-large',
              'notes-summary-native',
            ]) {
              try {
                const events = JSON.parse(
                  await readFile(join(appData, `shell-note-summary-${mode}-${runId}.txt`), 'utf8'),
                )
                await receipt(`note-summary-${mode}-events.json`, events)
              } catch (error) {
                if (error.code !== 'ENOENT') throw error
              }
            }
          const captures = join(privateArtifacts, `${phase.name}-captures`)
          try {
            await command(
              'xcrun',
              [
                'xcresulttool',
                'export',
                'attachments',
                '--path',
                resultBundle,
                '--output-path',
                captures,
              ],
              { drainProcessGroup: true },
            )
          } catch (error) {
            if (!phaseError) phaseError = error
          }
          let requestedTests
          try {
            if (phaseError) throw phaseError
            const testsJson = await command(
              'xcrun',
              [
                'xcresulttool',
                'get',
                'test-results',
                'tests',
                '--path',
                resultBundle,
                '--format',
                'json',
              ],
              { drainProcessGroup: true },
            )
            requestedTests = validateRequestedTests(testsJson, phase.tests)
            await phase.after?.()
          } catch (error) {
            await receipt(`${phase.name}-outcome.json`, {
              phase: phase.name,
              status: 'failed',
              requestedTests: phase.tests,
              captures,
            })
            throw error
          }
          await receipt(`${phase.name}-outcome.json`, {
            phase: phase.name,
            status: 'passed',
            requestedTests,
            captures,
            ...(recordVideo ? { video } : {}),
          })
        }
      },
    )
  } catch (error) {
    primaryError = error
  } finally {
    process.removeListener('SIGINT', interrupt)
    process.removeListener('SIGTERM', interrupt)
    if (primaryError) {
      try {
        await receipt('failure.json', { runId, provenance, cleanupResult, status: 'failed' })
      } catch (error) {
        process.stderr.write(`Could not persist shell failure receipt: ${String(error)}\n`)
      }
    }
  }
  try {
    await publishShellEvidence({
      secrets: [
        fixture?.password,
        fixture && Buffer.from(`${fixture.username}:${fixture.password}`).toString('base64'),
        'fixture-device-code',
        'fixture-acceptance-token',
      ],
      expectedTests,
      staging: privateArtifacts,
      destination: artifacts,
      evidence: {
        runId,
        status: primaryError ? 'failed' : 'passed',
        provenance: {
          sourceHead: provenance?.sourceHead,
          xcode: provenance?.xcode,
          runtime: provenance?.runtime,
          deviceType: provenance?.deviceType,
          signing: provenance?.signing,
          provisioning: provenance?.provisioning,
          builtApp: provenance?.builtApp,
          binaryHash: provenance?.binaryHash,
          bundleHash: provenance?.bundleHash,
        },
      },
    })
  } catch (error) {
    primaryError ??= error
  }
  if (primaryError) throw primaryError
  process.stdout.write(`Shell acceptance evidence: ${artifacts}\n`)
  return artifacts
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runShellSimulator().catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
}
