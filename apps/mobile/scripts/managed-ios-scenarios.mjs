import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { constants } from 'node:fs'
import {
  writeFile,
  readFile,
  chmod,
  rm,
  stat,
  realpath,
  symlink,
  mkdir,
  readdir,
  cp,
  link,
  lstat,
  rename,
  readlink,
  open,
} from 'node:fs/promises'
import { join, dirname, basename } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { readOwnedFile } from './ios-acceptance-session.mjs'
import { validateManagedCheckpoint } from './ios-phase-receipts.mjs'
import { createManagedGitFixture } from './managed-git-fixture.mjs'
import { runTransportCancellationIOSScenarios } from './transport-cancellation-ios-scenarios.mjs'
import { runAcquisitionCancellationIOSScenarios } from './acquisition-cancellation-ios-scenarios.mjs'
import { runNoteDraftIntegrationIOSScenarios } from './note-draft-integration-ios-scenarios.mjs'
import {
  selectIOSIntegrationCases,
  selectIOSReclamationCases,
  selectIOSRetainedCases,
  selectIOSMergeCompletionCases,
} from './ios-acceptance-plan.mjs'

async function preserveManagedIOSFailure({
  error,
  artifacts,
  documents,
  runId,
  active,
  outcomes,
  interruptions,
  reclamations,
  metadataOnlyPaths,
  deaths,
  roots,
  http,
  stop,
  closeFixture,
  removeRequest,
}) {
  const failures = []
  const attempt = async (name, action) => {
    try {
      await action()
    } catch (secondary) {
      failures.push({ name, error: String(secondary) })
    }
  }
  await attempt('primary', () =>
    writeFile(
      join(artifacts, 'managed-failure.json'),
      JSON.stringify(
        {
          runId,
          error: { name: error?.name, message: String(error), stack: error?.stack },
          active,
          roots,
          lastOutcome: outcomes.at(-1),
          interruptions,
          reclamations,
          deaths,
        },
        null,
        2,
      ),
    ),
  )
  await attempt('stop', stop)
  await attempt('fixture-cleanup', closeFixture)
  await attempt('request-cleanup', removeRequest)
  await attempt('http', () =>
    writeFile(join(artifacts, 'managed-http.json'), JSON.stringify(http, null, 2)),
  )
  const evidence = { runId, entries: [], failures }
  const output = join(artifacts, 'managed-failure-evidence')
  let bytes = 0
  let entries = 0
  const maximumBytes = 32 * 1024 * 1024
  const gitContent = /^(?:index|HEAD|config|packed-refs|holi-managed\.json|(?:refs|logs)\/.+)$/
  const metadataOnly = (path) =>
    [...metadataOnlyPaths].some((root) => path === root || path.startsWith(`${root}/`))
  const protectedName = (name) => /(?:^\.env(?:\.|$)|^\.secrets(?:\.|$)|\.local\.)/i.test(name)
  const snapshot = async (path, destination, content, depth = 0) => {
    if (++entries > 4096 || depth > 32) {
      evidence.entries.push({ path, omitted: 'entry/depth limit' })
      return
    }
    const info = await lstat(path, { bigint: true })
    const record = {
      path,
      dev: String(info.dev),
      ino: String(info.ino),
      size: String(info.size),
      mode: Number(info.mode),
      links: String(info.nlink),
    }
    evidence.entries.push(record)
    if (info.isSymbolicLink() || protectedName(basename(path)) || !(info.mode & 0o400n)) {
      record.omitted = 'protected, unreadable or symbolic entry; metadata only'
      return
    }
    if (info.isDirectory()) {
      if ((await realpath(path)) !== path) throw new Error('Evidence directory alias')
      for (const name of (await readdir(path)).sort()) {
        if (entries >= 4096) {
          record.omitted = 'entry limit'
          break
        }
        await attempt(`snapshot:${join(path, name)}`, () =>
          snapshot(join(path, name), join(destination, name), content, depth + 1),
        )
      }
      return
    }
    if (!info.isFile() || info.nlink !== 1n || metadataOnly(path) || !content(path)) {
      record.omitted = 'non-owned content or non-regular/single-link entry; metadata only'
      return
    }
    if (info.size > 16n * 1024n * 1024n || info.size > BigInt(maximumBytes - bytes)) {
      record.omitted = 'byte limit'
      return
    }
    const handle = await open(
      path,
      constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
    )
    try {
      const opened = await handle.stat({ bigint: true })
      if (
        !opened.isFile() ||
        opened.dev !== info.dev ||
        opened.ino !== info.ino ||
        opened.nlink !== 1n ||
        opened.size !== info.size ||
        !(opened.mode & 0o400n)
      )
        throw new Error('Evidence inode changed')
      const data = Buffer.alloc(Number(info.size))
      let offset = 0
      while (offset < data.length) {
        const { bytesRead } = await handle.read(data, offset, data.length - offset, offset)
        if (!bytesRead) throw new Error('Evidence truncated')
        offset += bytesRead
      }
      const after = await handle.stat({ bigint: true })
      const named = await lstat(path, { bigint: true })
      if (
        after.size !== opened.size ||
        after.mtimeNs !== opened.mtimeNs ||
        after.ctimeNs !== opened.ctimeNs ||
        named.dev !== after.dev ||
        named.ino !== after.ino
      )
        throw new Error('Evidence changed while reading')
      await mkdir(dirname(destination), { recursive: true })
      await writeFile(destination, data, { flag: 'wx', mode: 0o600 })
      bytes += data.length
      record.saved = destination
    } finally {
      await handle.close()
    }
  }
  for (const [i, root] of roots.entries()) {
    await attempt(`root:${root}`, () =>
      snapshot(root, join(output, 'roots', String(i)), (path) => {
        const relative = path.slice(root.length + 1)
        return relative.startsWith('.git/') && gitContent.test(relative.slice(5))
      }),
    )
  }
  const names = ['vault-format-report.json']
  if (active) names.push(`managed-checkpoint-${runId}-${active.caseId}.json`)
  for (const name of names) {
    await attempt(`report:${name}`, async () => {
      const path = join(documents, name)
      if ((await realpath(documents)) !== documents) throw new Error('Documents alias')
      const info = await lstat(path)
      if (
        !info.isFile() ||
        info.isSymbolicLink() ||
        info.nlink !== 1 ||
        info.size > 262144 ||
        !(info.mode & 0o400)
      )
        throw new Error('Unsafe report')
      const handle = await open(
        path,
        constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
      )
      let report
      try {
        const opened = await handle.stat()
        if (opened.dev !== info.dev || opened.ino !== info.ino || opened.size !== info.size)
          throw new Error('Report changed')
        const data = Buffer.alloc(info.size)
        const { bytesRead } = await handle.read(data, 0, data.length, 0)
        if (bytesRead !== data.length) throw new Error('Report truncated')
        report = JSON.parse(data.toString('utf8'))
      } finally {
        await handle.close()
      }
      if (
        report.runId !== runId ||
        (active && (report.managedGit?.caseId ?? report.caseId) !== active.caseId)
      )
        throw new Error('Uncorrelated report')
      await snapshot(path, join(output, name), () => true)
    })
  }
  await attempt('inventory', () =>
    writeFile(join(artifacts, 'managed-failure-inventory.json'), JSON.stringify(evidence, null, 2)),
  )
  if (failures.length) console.error('Managed evidence omissions:', JSON.stringify(failures))
}

/** @public */
export async function stopManagedIOSProcess({ pid, deadline, terminate }) {
  const isAlive = () => {
    try {
      process.kill(pid, 0)
      return true
    } catch (error) {
      if (error.code === 'ESRCH') return false
      throw error
    }
  }
  if (!isAlive()) return
  const remaining = deadline - Date.now()
  if (remaining <= 0) throw new Error('Managed app cleanup budget expired')
  await terminate(remaining)
  if (!isAlive()) return
  while (Date.now() < deadline) {
    await sleep(Math.min(50, Math.max(1, deadline - Date.now())))
    if (!isAlive()) return
  }
  throw new Error('Owned managed app did not drain before the cleanup budget')
}

export async function runManagedIOSScenarios({
  simulator,
  container,
  bundleId,
  artifacts,
  runId,
  command,
  session,
  cleanupCommand = command,
  finalizationDeadline: finalizationDeadlineLimit,
  finalizationBudgetMs = 10_000,
  beginFinalization,
  signal,
}) {
  let finalizationDeadline
  let fixture
  let transportCancellationScenarios
  let noteDraftScenarios
  const documents = join(container, 'Documents')
  const reportPath = join(documents, 'vault-format-report.json')
  const requestPath = join(documents, `managed-request-${runId}.json`)
  const outcomes = []
  const interruptions = []
  const reclamations = []
  const retainedMerges = []
  const completedMerges = []
  const coordinatorCases = []
  const coordinatorEndpoints = new Map()
  const metadataOnlyPaths = new Set()
  const deaths = []
  const ownedRoots = new Set()
  const cleanupFailures = []
  let primaryFailure = false
  let fixtureClosed = false
  let requestRemoved = false
  let proof
  let sessionDeaths = 0
  const sessionDeathBaseline = session?.summary().verifiedDeaths ?? 0
  let active,
    ordinal = 0
  const simctl = (...args) => command('xcrun', ['simctl', ...args])
  const withinFinalizationBudget = async (label, action) => {
    const remaining = finalizationDeadline - Date.now()
    if (remaining <= 0) throw new Error(`${label}: managed finalization budget expired`)
    let timer
    try {
      return await Promise.race([
        action(),
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`${label}: managed cleanup is unconfirmed`)),
            remaining,
          )
        }),
      ])
    } finally {
      clearTimeout(timer)
    }
  }
  const closeFixture = async () => {
    if (fixtureClosed || !fixture) return
    await fixture.close({ deadline: finalizationDeadline })
    fixtureClosed = true
  }
  const removeRequest = async () => {
    if (requestRemoved) return
    await rm(requestPath, { force: true })
    requestRemoved = true
  }
  const stop = async ({ finalizing = false } = {}) => {
    if (session || !active) return
    const deadline = finalizing ? finalizationDeadline : Date.now() + 5_000
    const pid = active.pid
    await stopManagedIOSProcess({
      pid,
      deadline,
      terminate: (remaining) =>
        finalizing
          ? cleanupCommand('xcrun', ['simctl', 'terminate', simulator, bundleId], {
              timeout: Math.min(3_000, remaining),
            })
          : simctl('terminate', simulator, bundleId),
    })
    active = undefined
  }
  const wait = async (path, matches, requestSignal = signal, checkpoint = false) => {
    const deadline = Date.now() + 45000
    while (Date.now() < deadline) {
      requestSignal?.throwIfAborted()
      process.kill(active.pid, 0)
      let value
      try {
        const text = checkpoint ? await readOwnedFile(path, 16_384) : await readFile(path, 'utf8')
        if (text !== undefined) value = JSON.parse(text)
      } catch (error) {
        if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
      }
      if (value !== undefined && matches(value)) return value
      await sleep(100, undefined, { signal: requestSignal })
    }
    throw Object.assign(new Error(`Managed app evidence timed out: ${path}`), {
      timedOut: true,
    })
  }
  const request = async (name, action, target, options = {}) => {
    if (!session) await stop()
    const caseId = `${++ordinal}-${name}`
    const payload = {
      runId,
      caseId,
      action,
      target,
      endpoint: coordinatorEndpoints.get(target.remote.toLowerCase()) ?? fixture.endpoint,
      username: fixture.username,
      ...options,
    }
    const token = payload.token ?? fixture.password
    delete payload.token
    delete payload.observePending
    const observePending = async (pending) => {
      if (!options.observePending) return pending
      const observer = new AbortController()
      const observerSignal = signal ? AbortSignal.any([signal, observer.signal]) : observer.signal
      const observation = Promise.resolve().then(() =>
        options.observePending({ caseId, signal: observerSignal }),
      )
      try {
        return (await Promise.all([pending, observation]))[0]
      } finally {
        observer.abort()
        await observation.catch(() => undefined)
      }
    }
    const startedAt = Date.now()
    const observeHeld = async (pid, generation, requestSignal) => {
      const marker = await wait(
        join(documents, `managed-checkpoint-${runId}-${caseId}.json`),
        (value) => value.held === true,
        requestSignal,
        true,
      )
      return validateManagedCheckpoint(marker, {
        runId,
        caseId,
        pid,
        generation,
        action,
        root: target.root,
        mergeId: payload.mergeId,
        acknowledgmentId: payload.acknowledgmentId,
        phase: options.holdAt,
        path: options.holdPath,
        occurrence: options.holdOccurrence,
        startedAt,
      })
    }
    let pid
    let managedResult
    if (session) {
      const acceptanceCommand = { phase: 'managed-git', managedRequest: payload }
      if (options.holdAt) {
        const receipt = await session.interrupt(acceptanceCommand, {
          caseId,
          credential: token,
          signal,
          observeCheckpoint: async (identity) => {
            pid = identity.pid
            active = { pid, caseId, action, target, launchedAt: Date.now() }
            return observeHeld(pid, identity.generation, identity.signal)
          },
        })
        active = undefined
        const marker = receipt.checkpoint
        assert.equal(receipt.interruptedPid, pid)
        marker.interruptionReceipt = {
          pid: receipt.interruptedPid,
          verified: true,
          interruptedAt: Date.now(),
        }
        return marker
      }
      managedResult = await observePending(
        session.request(acceptanceCommand, {
          caseId,
          credential: token,
          signal,
        }),
      )
      pid = session.summary().pid
      assert.ok(Number.isSafeInteger(pid) && pid > 0)
      active = { pid, caseId, action, target, launchedAt: Date.now() }
    } else {
      await writeFile(requestPath, JSON.stringify(payload))
      await rm(reportPath, { force: true })
      const output = await command('xcrun', ['simctl', 'launch', simulator, bundleId], {
        env: {
          ...process.env,
          SIMCTL_CHILD_HOLI_COMPAT_RUN_ID: runId,
          SIMCTL_CHILD_HOLI_STORAGE_PHASE: 'managed-git',
          SIMCTL_CHILD_HOLI_MANAGED_GIT_REQUEST: requestPath,
          SIMCTL_CHILD_HOLI_MANAGED_GIT_CREDENTIAL: token,
        },
      })
      pid = Number(output.match(/: (\d+)$/)?.[1])
      assert.ok(Number.isSafeInteger(pid) && pid > 0)
      active = { pid, caseId, action, target, launchedAt: Date.now() }
    }
    if (options.holdAt) return observeHeld(pid, null, signal)
    const report = session
      ? managedResult?.report
      : await observePending(
          wait(
            reportPath,
            (value) =>
              value.runId === runId &&
              value.managedGit?.caseId === caseId &&
              value.managedGit?.pid === pid,
          ),
        )
    assert.equal(report.runId, runId)
    assert.equal(report.phase, 'managed-git')
    assert.ok(report.managedGit, JSON.stringify(report))
    assert.equal(report.managedGit.caseId, caseId)
    assert.equal(report.managedGit.pid, pid)
    assert.equal(report.managedGit.generation, session?.summary().generation ?? null)
    assert.equal(report.managedGit.runId, runId)
    assert.equal(report.managedGit.action, action)
    outcomes.push(report.managedGit)
    await writeFile(
      join(artifacts, 'managed-outcomes.json'),
      JSON.stringify({ runId, outcomes }, null, 2),
    )
    return report.managedGit
  }
  const killOwned = async (marker) => {
    if (session) {
      assert.equal(marker.runId, runId)
      assert.equal(marker.held, true)
      assert.ok(active === undefined, 'Interrupted session process is still considered active')
      assert.equal(marker.interruptionReceipt?.verified, true)
      const receipt = {
        pid: marker.interruptionReceipt.pid,
        caseId: marker.caseId,
        deathObservedAt: marker.interruptionReceipt.interruptedAt,
        signal: 'SIGKILL',
      }
      sessionDeaths++
      assert.equal(session.summary().verifiedDeaths, sessionDeathBaseline + sessionDeaths)
      await transportCancellationScenarios?.afterDeath()
      await noteDraftScenarios?.afterDeath(marker)
      return receipt
    }
    assert.ok(active, 'No owned app to interrupt')
    assert.equal(marker.runId, runId)
    assert.equal(marker.caseId, active.caseId)
    assert.equal(marker.pid, active.pid)
    assert.equal(marker.held, true)
    const app = await simctl('get_app_container', simulator, bundleId, 'app')
    const executable = await command('ps', ['-p', String(active.pid), '-o', 'comm='])
    assert.equal(await realpath(executable), await realpath(join(app, 'mobile')))
    assert.ok(Date.now() < marker.holdDeadline, 'Refusing a kill after the synchronous hold')
    const pid = active.pid
    process.kill(pid, 'SIGKILL')
    const deadline = Date.now() + 5000
    while (Date.now() < deadline) {
      try {
        process.kill(pid, 0)
      } catch (error) {
        if (error.code !== 'ESRCH') throw error
        active = undefined
        const receipt = {
          pid,
          caseId: marker.caseId,
          deathObservedAt: Date.now(),
          signal: 'SIGKILL',
        }
        await transportCancellationScenarios?.afterDeath()
        await noteDraftScenarios?.afterDeath(marker)
        return receipt
      }
      await sleep(50)
    }
    throw new Error('Owned interrupted app death was not observed')
  }
  const targetFor = (name, branch = 'review/mobile') => {
    const root = join(documents, `managed-${runId}-${name}`)
    ownedRoots.add(root)
    return { remote: 'fixture/vault', root, branch }
  }
  const coordinatorTarget = (name, branch = 'review/mobile') => {
    const remote = `ios-${runId.slice(0, 24)}/${name}`
    const root = join(documents, 'vaults', remote)
    ownedRoots.add(root)
    return { remote, root, branch }
  }
  const coordinatorRequest = async (name, action, target, options) => {
    if (!coordinatorEndpoints.has(target.remote.toLowerCase()))
      coordinatorEndpoints.set(
        target.remote.toLowerCase(),
        await fixture.addRemote(target.remote.toLowerCase(), {
          partial: name === 'coordinator-refused-partial',
        }),
      )
    const endpoint = coordinatorEndpoints.get(target.remote.toLowerCase())
    const result = await request(name, `coordinator-${action}`, target, { endpoint, ...options })
    coordinatorCases.push({
      name,
      action,
      ok: result.ok,
      pid: result.pid,
      selection: result.selection,
      nativeId: result.identity?.nativeId,
    })
    await writeFile(
      join(artifacts, 'managed-coordinator.json'),
      JSON.stringify({ runId, coordinatorCases }, null, 2),
    )
    return result
  }
  const passed = (result) => assert.equal(result.ok, true, JSON.stringify(result))
  const refused = (result) => assert.equal(result.ok, false, JSON.stringify(result))
  const requestOrdinary = (name, action, target, options) =>
    fixture.withCanonicalOrigin(target, () => request(name, action, target, options))
  const refusedByRetainedMerge = (result) => {
    refused(result)
    assert.match(result.message, /retained merge/i)
  }
  try {
    fixture = await createManagedGitFixture(artifacts)
    await simctl('keychain', simulator, 'add-root-cert', fixture.cert)
    noteDraftScenarios = await runNoteDraftIntegrationIOSScenarios({
      runId,
      fixture,
      git: fixture.git,
      gitBytes: fixture.gitBytes,
      bare: fixture.bare,
      targetFor,
      request,
      passed,
      refused,
      artifacts,
      async capture(name, action) {
        signal?.throwIfAborted()
        const video = join(artifacts, `${name}.mp4`)
        const recording = spawn(
          'xcrun',
          ['simctl', 'io', simulator, 'recordVideo', '--codec=h264', video],
          { stdio: ['ignore', 'pipe', 'pipe'] },
        )
        let output = ''
        let ready
        const started = new Promise((resolve) => {
          ready = resolve
        })
        const observe = (data) => {
          output = `${output}${data}`.slice(-8192)
          if (/Recording started/i.test(output)) ready()
        }
        recording.stdout.on('data', observe)
        recording.stderr.on('data', observe)
        const closed = new Promise((resolve) => {
          recording.once('error', (error) => resolve({ error }))
          recording.once('close', (code, signal) => resolve({ code, signal }))
        })
        const bounded = async (promise, milliseconds, label) => {
          let timer
          try {
            return await Promise.race([
              promise,
              new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error(label)), milliseconds)
              }),
            ])
          } finally {
            clearTimeout(timer)
          }
        }
        const interrupt = () => recording.kill('SIGINT')
        signal?.addEventListener('abort', interrupt, { once: true })
        const finishRecording = async () => {
          interrupt()
          let result
          try {
            result = await bounded(closed, 3000, 'Owned video recorder did not stop')
          } catch (error) {
            recording.kill('SIGKILL')
            await bounded(closed, 1000, 'Owned video recorder did not drain')
            throw error
          }
          if (result.error) throw result.error
          assert.equal(result.code, 0, `Video recorder failed: ${output}`)
          assert.ok((await stat(video)).size > 0, 'Owned video artifact is empty')
        }
        let captureFailure
        let failed = false
        try {
          await bounded(
            Promise.race([
              started,
              closed.then(({ error, code }) => {
                throw error ?? new Error(`Video recorder exited before readiness: ${code}`)
              }),
            ]),
            5000,
            'Owned video recorder did not start',
          )
          signal?.throwIfAborted()
          await action()
          await sleep(250, undefined, { signal })
          await simctl('io', simulator, 'screenshot', join(artifacts, `${name}.png`))
          await sleep(750, undefined, { signal })
        } catch (error) {
          failed = true
          throw error
        } finally {
          signal?.removeEventListener('abort', interrupt)
          try {
            await finishRecording()
          } catch (error) {
            captureFailure = error
            if (failed) console.error('Owned scenario video cleanup failed:', error)
          }
        }
        if (captureFailure) throw captureFailure
      },
    })
    const coordinatorOne = coordinatorTarget('one')
    const coordinatorTwo = coordinatorTarget('two', 'main')
    const selectionOf = ({ remote, branch }) => ({ remote, branch })
    const firstCoordinator = await coordinatorRequest(
      'coordinator-first',
      'acquire',
      coordinatorOne,
    )
    passed(firstCoordinator)
    assert.deepEqual(firstCoordinator.selection, selectionOf(coordinatorOne))
    const firstBinding = await readFile(join(coordinatorOne.root, '.git/holi-managed.json'))
    assert.equal(firstCoordinator.identity.nativeId, JSON.parse(firstBinding).nativeId)
    assert.equal(
      await fixture.git(coordinatorOne.root, 'symbolic-ref', 'HEAD'),
      'refs/heads/review/mobile',
    )
    assert.equal(
      await readFile(join(coordinatorOne.root, 'selected.md'), 'utf8'),
      'selected branch bytes\n',
    )
    const selectedOne = async () => {
      const restored = await coordinatorRequest(
        'coordinator-preserved-selection',
        'restore',
        coordinatorOne,
        { offlineCredential: true },
      )
      passed(restored)
      assert.deepEqual(restored.selection, selectionOf(coordinatorOne))
      assert.equal(restored.identity.nativeId, firstCoordinator.identity.nativeId)
      assert.deepEqual(
        await readFile(join(coordinatorOne.root, '.git/holi-managed.json')),
        firstBinding,
      )
    }
    for (const [name, options, branch] of [
      ['auth', { token: 'invalid-disposable-token' }, 'main'],
      ['branch', {}, 'missing-branch'],
      ['partial', {}, 'main'],
    ]) {
      const failed = coordinatorTarget(`refused-${name}`, branch)
      refused(await coordinatorRequest(`coordinator-refused-${name}`, 'acquire', failed, options))
      await assert.rejects(stat(failed.root), { code: 'ENOENT' })
      await selectedOne()
    }
    refused(
      await coordinatorRequest('coordinator-activation-failure', 'acquire', coordinatorTwo, {
        failActivation: true,
      }),
    )
    const secondBinding = await readFile(join(coordinatorTwo.root, '.git/holi-managed.json'))
    assert.equal(await fixture.git(coordinatorTwo.root, 'symbolic-ref', 'HEAD'), 'refs/heads/main')
    assert.equal(
      await readFile(join(coordinatorTwo.root, 'main.md'), 'utf8'),
      'main branch bytes\n',
    )
    await selectedOne()
    await fixture.offline()
    const coordinatorOfflineTraffic = fixture.requests.length
    try {
      const opened = await coordinatorRequest(
        'coordinator-recover-activation',
        'open',
        coordinatorTwo,
        { offlineCredential: true },
      )
      passed(opened)
      assert.equal(opened.identity.nativeId, JSON.parse(secondBinding).nativeId)
      passed(
        await coordinatorRequest('coordinator-switch-one', 'open', coordinatorOne, {
          offlineCredential: true,
        }),
      )
      passed(
        await coordinatorRequest('coordinator-switch-two', 'open', coordinatorTwo, {
          offlineCredential: true,
        }),
      )
      const restored = await coordinatorRequest(
        'coordinator-restored-two',
        'restore',
        coordinatorTwo,
        { offlineCredential: true },
      )
      passed(restored)
      assert.deepEqual(restored.selection, selectionOf(coordinatorTwo))
      const listed = await coordinatorRequest('coordinator-list', 'list', coordinatorTwo, {
        offlineCredential: true,
      })
      passed(listed)
      assert.deepEqual(listed.selections, [
        selectionOf(coordinatorOne),
        selectionOf(coordinatorTwo),
      ])
      refused(
        await coordinatorRequest(
          'coordinator-wrong-branch',
          'open',
          { ...coordinatorOne, branch: 'main' },
          { offlineCredential: true },
        ),
      )
      const bindingPath = join(coordinatorOne.root, '.git/holi-managed.json')
      const wrongBinding = { ...JSON.parse(firstBinding), remote: 'wrong/identity' }
      await writeFile(bindingPath, JSON.stringify(wrongBinding))
      try {
        refused(
          await coordinatorRequest('coordinator-wrong-identity', 'open', coordinatorOne, {
            offlineCredential: true,
          }),
        )
        const stillSelected = await coordinatorRequest(
          'coordinator-identity-preserved',
          'restore',
          coordinatorTwo,
          { offlineCredential: true },
        )
        passed(stillSelected)
        assert.deepEqual(stillSelected.selection, selectionOf(coordinatorTwo))
      } finally {
        await writeFile(bindingPath, firstBinding)
      }
      assert.equal(fixture.requests.length, coordinatorOfflineTraffic)
    } finally {
      await fixture.online()
    }
    for (const phase of ['before-publication', 'after-publication', 'after-rename']) {
      const interrupted = coordinatorTarget(`death-${phase}`)
      coordinatorEndpoints.set(interrupted.remote, await fixture.addRemote(interrupted.remote))
      const marker = await request(
        `coordinator-kill-${phase}`,
        'coordinator-acquire',
        interrupted,
        { holdAt: phase, endpoint: coordinatorEndpoints.get(interrupted.remote) },
      )
      const death = await killOwned(marker)
      deaths.push({ name: `coordinator-${phase}`, marker, death })
      assert.equal(marker.paths.target, interrupted.root)
      if (phase === 'before-publication')
        await assert.rejects(stat(interrupted.root), { code: 'ENOENT' })
      else
        assert.equal(
          await fixture.git(interrupted.root, 'symbolic-ref', 'HEAD'),
          'refs/heads/review/mobile',
        )
      const stageBinding = await readFile(
        join(
          phase === 'before-publication' ? marker.paths.stage : interrupted.root,
          '.git/holi-managed.json',
        ),
      )
      await fixture.offline()
      const traffic = fixture.requests.length
      try {
        const restored = await coordinatorRequest(
          `coordinator-cold-${phase}`,
          'restore',
          coordinatorTwo,
          { offlineCredential: true },
        )
        passed(restored)
        assert.notEqual(restored.pid, marker.pid)
        assert.deepEqual(restored.selection, selectionOf(coordinatorTwo))
        if (phase !== 'before-publication') {
          const opened = await coordinatorRequest(
            'coordinator-cold-published-open',
            'open',
            interrupted,
            { offlineCredential: true },
          )
          passed(opened)
          assert.equal(opened.identity.nativeId, JSON.parse(stageBinding).nativeId)
          const caseOpened = await coordinatorRequest(
            'coordinator-case-identity',
            'open',
            { ...interrupted, remote: interrupted.remote.toUpperCase() },
            { offlineCredential: true },
          )
          passed(caseOpened)
          assert.deepEqual(caseOpened.selection, selectionOf(interrupted))
        } else {
          refused(
            await coordinatorRequest('coordinator-cold-unpublished-refusal', 'open', interrupted, {
              offlineCredential: true,
            }),
          )
          assert.deepEqual(
            await readFile(join(marker.paths.stage, '.git/holi-managed.json')),
            stageBinding,
          )
        }
        assert.equal(fixture.requests.length, traffic)
      } finally {
        await fixture.online()
      }
      const resumed = await coordinatorRequest(
        `coordinator-resume-${phase}`,
        'acquire',
        interrupted,
      )
      passed(resumed)
      assert.equal(resumed.identity.nativeId, JSON.parse(stageBinding).nativeId)
      assert.deepEqual(
        await readFile(join(interrupted.root, 'selected.md')),
        await fixture.gitBytes(fixture.bare, 'show', 'refs/heads/review/mobile:selected.md'),
      )
      const receipt = JSON.parse(
        await readFile(join(marker.paths.container, '.holi-acquisition.json'), 'utf8'),
      )
      assert.equal(receipt.target, interrupted.root)
      assert.equal(receipt.nativeId, JSON.parse(stageBinding).nativeId)
      assert.equal(receipt.phase, 'after-publication')
      await assert.rejects(stat(marker.paths.stage), { code: 'ENOENT' })
      passed(
        await coordinatorRequest('coordinator-reset-selection', 'open', coordinatorTwo, {
          offlineCredential: true,
        }),
      )
    }
    const cancellationCases = await runAcquisitionCancellationIOSScenarios({
      fixture,
      coordinatorTarget,
      coordinatorRequest,
      coordinatorEndpoints,
      previous: coordinatorTwo,
      documents,
      runId,
      signal,
    })
    transportCancellationScenarios = await runTransportCancellationIOSScenarios({
      fixture,
      coordinatorTarget,
      coordinatorEndpoints,
      request,
      documents,
      runId,
      signal,
    })
    const target = targetFor('selected')
    const unrelatedBefore = await fixture.git(fixture.bare, 'rev-parse', 'refs/heads/main')
    const acquired = await request('selected-clone', 'acquire', target)
    passed(acquired)
    assert.equal(acquired.identity.remote, target.remote)
    assert.equal(acquired.identity.branch, target.branch)
    assert.equal(await fixture.git(target.root, 'symbolic-ref', 'HEAD'), 'refs/heads/review/mobile')
    assert.equal(await fixture.git(target.root, 'rev-parse', 'HEAD'), fixture.selectedHead)
    assert.equal(
      await readFile(join(target.root, 'selected.md'), 'utf8'),
      'selected branch bytes\n',
    )
    assert.deepEqual(
      await readFile(join(target.root, 'assets/binary.bin')),
      Buffer.from(Array.from({ length: 256 }, (_, i) => i)),
    )
    assert.equal((await stat(join(target.root, 'run.sh'))).mode & 0o111, 0o111)
    assert.match(await fixture.git(target.root, 'ls-files', '--stage', 'run.sh'), /^100755 /)
    const restored = await request('cold-reopen', 'reopen', target)
    passed(restored)
    assert.equal(restored.identity.nativeId, acquired.identity.nativeId)
    const alias = `${target.root}-alias`
    await symlink(target.root, alias)
    const aliased = await request('canonical-alias', 'reopen', { ...target, root: alias })
    passed(aliased)
    assert.equal(aliased.identity.nativeId, acquired.identity.nativeId)
    await writeFile(join(fixture.seed, 'remote.md'), 'server update\n')
    await mkdir(join(fixture.seed, 'nested/structural'), { recursive: true })
    await writeFile(join(fixture.seed, 'nested/structural/old.md'), 'replace directory\n')
    await writeFile(join(fixture.seed, 'replace-me'), 'replace file\n')
    await fixture.git(fixture.seed, 'add', '.')
    await fixture.git(fixture.seed, 'commit', '-m', 'server update')
    await fixture.git(fixture.seed, 'push', fixture.bare, 'HEAD:refs/heads/review/mobile')
    const advanced = await fixture.git(fixture.seed, 'rev-parse', 'HEAD')
    passed(await request('fetch-selected', 'fetch', target))
    assert.equal(await fixture.git(target.root, 'rev-parse', 'HEAD'), fixture.selectedHead)
    assert.equal(
      await fixture.git(target.root, 'rev-parse', 'refs/remotes/origin/review/mobile'),
      advanced,
    )
    await assert.rejects(readFile(join(target.root, 'remote.md')), { code: 'ENOENT' })
    const recovered = await request('publish-recovers-behind', 'publish', target, {
      metadata: {
        message: 'Recover publication',
        author: { name: 'Holi fixture', email: 'fixture@example.invalid' },
      },
    })
    passed(recovered)
    const recoveredHead = await fixture.git(target.root, 'rev-parse', 'HEAD')
    assert.equal(recoveredHead, advanced)
    assert.equal(
      await fixture.git(fixture.bare, 'rev-parse', 'refs/heads/review/mobile'),
      recoveredHead,
    )
    assert.equal(await readFile(join(target.root, 'remote.md'), 'utf8'), 'server update\n')

    const structuralTarget = targetFor('nested-structural-obstruction')
    passed(await request('nested-structural-clone', 'acquire', structuralTarget))
    const privatePath = join(structuralTarget.root, 'nested/structural/private.local.md')
    await writeFile(privatePath, 'protected untracked sibling must survive\n', { mode: 0o600 })
    const privateBefore = await readFile(privatePath)
    const privateMode = (await stat(privatePath)).mode & 0o777
    const structuralHead = await fixture.git(structuralTarget.root, 'rev-parse', 'HEAD')
    const structuralHeadBytes = await readFile(join(structuralTarget.root, '.git/HEAD'))
    const structuralIndex = await readFile(join(structuralTarget.root, '.git/index'))
    const structuralFiles = new Map()
    for (const path of (await fixture.git(structuralTarget.root, 'ls-files', '-z'))
      .split('\0')
      .filter(Boolean)) {
      structuralFiles.set(path, {
        bytes: await readFile(join(structuralTarget.root, path)),
        mode: (await stat(join(structuralTarget.root, path))).mode & 0o777,
      })
    }

    await rm(join(fixture.seed, 'nested'), { recursive: true })
    await writeFile(join(fixture.seed, 'nested'), 'replace directory with file\n')
    await rm(join(fixture.seed, 'replace-me'))
    await mkdir(join(fixture.seed, 'replace-me'), { recursive: true })
    await writeFile(join(fixture.seed, 'replace-me/child.md'), 'replace file with directory\n')
    await writeFile(join(fixture.seed, 'selected.md'), 'incoming text update\n')
    await rm(join(fixture.seed, 'assets/binary.bin'))
    await writeFile(join(fixture.seed, 'assets/binary.bin'), Buffer.from([0, 255, 17, 128]))
    await chmod(join(fixture.seed, 'run.sh'), 0o644)
    await rm(join(fixture.seed, 'main.md'))
    await fixture.git(fixture.seed, 'add', '-A')
    await fixture.git(fixture.seed, 'commit', '-m', 'integrate incoming changes')
    await fixture.git(fixture.seed, 'push', fixture.bare, 'HEAD:refs/heads/review/mobile')
    const integratedHead = await fixture.git(fixture.seed, 'rev-parse', 'HEAD')
    refused(await request('integrate-nested-structural-obstruction', 'integrate', structuralTarget))
    const assertStructuralPreserved = async () => {
      assert.equal(await fixture.git(structuralTarget.root, 'rev-parse', 'HEAD'), structuralHead)
      assert.deepEqual(
        await readFile(join(structuralTarget.root, '.git/HEAD')),
        structuralHeadBytes,
      )
      assert.deepEqual(await readFile(join(structuralTarget.root, '.git/index')), structuralIndex)
      for (const [path, before] of structuralFiles) {
        assert.deepEqual(await readFile(join(structuralTarget.root, path)), before.bytes)
        assert.equal((await stat(join(structuralTarget.root, path))).mode & 0o777, before.mode)
      }
      assert.deepEqual(await readFile(privatePath), privateBefore)
      assert.equal((await stat(privatePath)).mode & 0o777, privateMode)
    }
    await assertStructuralPreserved()
    await fixture.offline()
    const structuralTraffic = fixture.requests.length
    try {
      passed(await request('nested-refusal-readable', 'readonly-status', structuralTarget))
      passed(await request('nested-refusal-recovery', 'offline-storage-recovery', structuralTarget))
      passed(
        await request(
          'nested-refusal-recovery-repeat',
          'offline-storage-recovery',
          structuralTarget,
        ),
      )
      await assertStructuralPreserved()
      assert.equal(fixture.requests.length, structuralTraffic)
    } finally {
      await fixture.online()
    }
    await rm(privatePath)
    passed(await request('integrate-nested-after-obstruction', 'integrate', structuralTarget))
    assert.equal(await fixture.git(structuralTarget.root, 'rev-parse', 'HEAD'), integratedHead)
    assert.equal(
      await readFile(join(structuralTarget.root, 'nested'), 'utf8'),
      'replace directory with file\n',
    )
    passed(await request('nested-completed-readable', 'readonly-status', structuralTarget))
    passed(await request('fetch-before-offline-integration', 'fetch', target))
    await fixture.offline()
    const offlineIntegrationTraffic = fixture.requests.length
    try {
      passed(await request('integrate-fetched-offline', 'integrate-fetched', target))
      assert.equal(await fixture.git(target.root, 'rev-parse', 'HEAD'), integratedHead)
      assert.equal(
        await fixture.git(target.root, 'write-tree'),
        await fixture.git(fixture.seed, 'rev-parse', `${integratedHead}^{tree}`),
      )
      assert.equal(
        await readFile(join(target.root, 'selected.md'), 'utf8'),
        'incoming text update\n',
      )
      passed(await request('integrate-fetched-offline-repeat', 'integrate-fetched', target))
      assert.equal(await fixture.git(target.root, 'rev-parse', 'HEAD'), integratedHead)
      assert.equal(fixture.requests.length, offlineIntegrationTraffic)
    } finally {
      await fixture.online()
    }
    passed(await request('integrate-incoming', 'integrate', target))
    assert.equal(await fixture.git(target.root, 'rev-parse', 'HEAD'), integratedHead)
    assert.equal(await fixture.git(target.root, 'symbolic-ref', 'HEAD'), 'refs/heads/review/mobile')
    assert.equal(await readFile(join(target.root, 'selected.md'), 'utf8'), 'incoming text update\n')
    assert.deepEqual(
      await readFile(join(target.root, 'assets/binary.bin')),
      Buffer.from([0, 255, 17, 128]),
    )
    assert.equal((await stat(join(target.root, 'run.sh'))).mode & 0o111, 0)
    assert.equal(
      await fixture
        .git(target.root, 'ls-files', '--stage', 'run.sh')
        .then((line) => line.slice(0, 6)),
      '100644',
    )
    await assert.rejects(readFile(join(target.root, 'main.md')), { code: 'ENOENT' })
    assert.equal(
      await readFile(join(target.root, 'nested'), 'utf8'),
      'replace directory with file\n',
    )
    assert.equal(
      await readFile(join(target.root, 'replace-me/child.md'), 'utf8'),
      'replace file with directory\n',
    )
    assert.equal(await fixture.git(target.root, 'status', '--porcelain'), '')
    passed(await request('integrate-equal', 'integrate', target))
    assert.equal(await fixture.git(target.root, 'rev-parse', 'HEAD'), integratedHead)
    await fixture.git(fixture.bare, 'update-ref', 'refs/heads/review/mobile', fixture.selectedHead)
    passed(await request('integrate-contained', 'integrate', target))
    assert.equal(await fixture.git(target.root, 'rev-parse', 'HEAD'), integratedHead)
    const unrelatedAfterIntegration = await fixture.git(
      fixture.bare,
      'rev-parse',
      'refs/heads/main',
    )
    assert.equal(unrelatedAfterIntegration, unrelatedBefore)
    const refusalTarget = targetFor('integration-refusals')
    passed(await request('integration-refusal-clone', 'acquire', refusalTarget))
    const refusalIndex = join(refusalTarget.root, '.git/index')
    const refusalAdvance = async (message) => {
      await writeFile(join(fixture.seed, 'selected.md'), `${message} remote bytes\n`)
      await writeFile(join(fixture.seed, 'integration-incoming.md'), 'incoming obstruction\n')
      await fixture.git(fixture.seed, 'add', '.')
      await fixture.git(fixture.seed, 'commit', '-m', message)
      await fixture.git(fixture.seed, 'push', fixture.bare, 'HEAD:refs/heads/review/mobile')
    }
    const assertIntegrationRefusedWithoutMutation = async (name) => {
      const beforeHead = await fixture.git(refusalTarget.root, 'rev-parse', 'HEAD')
      const beforeIndex = await readFile(refusalIndex)
      const beforeSelected = await readFile(join(refusalTarget.root, 'selected.md'))
      const beforeMode = (await stat(join(refusalTarget.root, 'run.sh'))).mode & 0o777
      const incomingPath = join(refusalTarget.root, 'integration-incoming.md')
      const beforeIncoming = await readFile(incomingPath).catch((error) => {
        if (error.code === 'ENOENT') return null
        throw error
      })
      const result = await request(name, 'integrate', refusalTarget)
      refused(result)
      assert.equal(await fixture.git(refusalTarget.root, 'rev-parse', 'HEAD'), beforeHead)
      assert.deepEqual(await readFile(refusalIndex), beforeIndex)
      assert.deepEqual(await readFile(join(refusalTarget.root, 'selected.md')), beforeSelected)
      assert.equal((await stat(join(refusalTarget.root, 'run.sh'))).mode & 0o777, beforeMode)
      const afterIncoming = await readFile(incomingPath).catch((error) => {
        if (error.code === 'ENOENT') return null
        throw error
      })
      assert.deepEqual(afterIncoming, beforeIncoming)
    }
    await refusalAdvance('tracked refusal')
    await writeFile(join(refusalTarget.root, 'selected.md'), 'local modified bytes\n')
    await assertIntegrationRefusedWithoutMutation('integrate-modified-tracked')
    await rm(join(refusalTarget.root, 'selected.md'))
    await fixture.git(refusalTarget.root, 'checkout', '--', 'selected.md')
    await writeFile(join(refusalTarget.root, 'staged-sentinel.md'), 'staged bytes\n')
    await fixture.git(refusalTarget.root, 'add', 'staged-sentinel.md')
    await assertIntegrationRefusedWithoutMutation('integrate-staged-change')
    await fixture.git(refusalTarget.root, 'reset', '--', 'staged-sentinel.md')
    await rm(join(refusalTarget.root, 'staged-sentinel.md'))
    await fixture.git(refusalTarget.root, 'checkout', '--', 'selected.md')
    await writeFile(join(refusalTarget.root, 'integration-incoming.md'), 'untracked sentinel\n')
    const obstruction = await readFile(join(refusalTarget.root, 'integration-incoming.md'))
    await assertIntegrationRefusedWithoutMutation('integrate-untracked-obstruction')
    assert.deepEqual(
      await readFile(join(refusalTarget.root, 'integration-incoming.md')),
      obstruction,
    )
    await rm(join(refusalTarget.root, 'integration-incoming.md'))
    const refusalBase = await fixture.git(fixture.bare, 'rev-parse', 'refs/heads/review/mobile')
    const rejectRemoteTree = async (name, files) => {
      const entries = (await fixture.gitBytes(fixture.seed, 'ls-tree', '-z', refusalBase))
        .toString()
        .split(String.fromCharCode(0))
        .filter(Boolean)
        .map((record) => {
          const [, mode, oid, path] = record.match(/^([0-9]+) (?:tree|blob) ([0-9a-f]+)\t(.*)$/s)
          return { mode, oid, path }
        })
      const blobPath = join(artifacts, 'refusal-blob')
      for (const [path, bytes] of files) {
        await writeFile(blobPath, bytes)
        entries.push({
          mode: '100644',
          oid: await fixture.git(fixture.seed, 'hash-object', '-w', blobPath),
          path,
        })
      }
      entries.sort((a, b) =>
        Buffer.compare(
          Buffer.from(a.path + (a.mode === '040000' ? '/' : '')),
          Buffer.from(b.path + (b.mode === '040000' ? '/' : '')),
        ),
      )
      const treePath = join(artifacts, 'refusal-tree')
      await writeFile(
        treePath,
        Buffer.concat(
          entries.flatMap(({ mode, oid, path }) => [
            Buffer.from(Number.parseInt(mode, 8).toString(8) + ' ' + path + String.fromCharCode(0)),
            Buffer.from(oid, 'hex'),
          ]),
        ),
      )
      const tree = await fixture.git(fixture.seed, 'hash-object', '-t', 'tree', '-w', treePath)
      const commit = await fixture.git(
        fixture.seed,
        'commit-tree',
        tree,
        '-p',
        refusalBase,
        '-m',
        name,
      )
      await fixture.git(fixture.seed, 'push', fixture.bare, commit + ':refs/heads/review/mobile')
      await assertIntegrationRefusedWithoutMutation(name)
      await fixture.git(fixture.bare, 'update-ref', 'refs/heads/review/mobile', refusalBase)
    }
    await rejectRemoteTree('integrate-protected-tree', [['.env', 'protected remote bytes\n']])
    await rejectRemoteTree('integrate-filesystem-aliases', [
      ['Alias.md', 'case alias\n'],
      ['alias.md', 'case alias\n'],
      ['Café.md', 'unicode alias\n'],
      ['Cafe\u0301.md', 'unicode alias\n'],
    ])

    await fixture.git(refusalTarget.root, 'config', 'user.name', 'Holi fixture')
    await fixture.git(refusalTarget.root, 'config', 'user.email', 'fixture@example.invalid')
    await writeFile(join(refusalTarget.root, 'divergent.md'), 'independent local commit\n')
    await fixture.git(refusalTarget.root, 'add', 'divergent.md')
    await fixture.git(refusalTarget.root, 'commit', '-m', 'local divergent history')
    const divergentTip = await fixture.git(refusalTarget.root, 'rev-parse', 'HEAD')
    const remoteTip = await fixture.git(fixture.bare, 'rev-parse', 'refs/heads/review/mobile')
    await assert.rejects(
      fixture.git(refusalTarget.root, 'merge-base', '--is-ancestor', divergentTip, remoteTip),
    )
    await assert.rejects(
      fixture.git(refusalTarget.root, 'merge-base', '--is-ancestor', remoteTip, divergentTip),
    )
    await assertIntegrationRefusedWithoutMutation('integrate-divergent-history')
    assert.equal(await fixture.git(refusalTarget.root, 'status', '--porcelain'), '')
    assert.equal(
      await readFile(join(refusalTarget.root, 'divergent.md'), 'utf8'),
      'independent local commit\n',
    )

    await fixture.git(fixture.bare, 'update-ref', 'refs/heads/review/mobile', integratedHead)
    assert.equal(
      await fixture.git(fixture.bare, 'rev-parse', 'refs/heads/review/mobile'),
      integratedHead,
    )
    await fixture.git(
      target.root,
      'fetch',
      fixture.bare,
      'refs/heads/review/mobile:refs/remotes/origin/review/mobile',
    )
    assert.equal(
      await fixture.git(target.root, 'rev-parse', 'refs/remotes/origin/review/mobile'),
      integratedHead,
    )
    assert.equal(await fixture.git(target.root, 'rev-parse', 'HEAD'), integratedHead)

    await fixture.git(target.root, 'config', 'user.name', 'Holi fixture')
    await fixture.git(target.root, 'config', 'user.email', 'fixture@example.invalid')
    await writeFile(join(target.root, 'client.md'), 'client update\n')
    await writeFile(join(target.root, 'machine.local.md'), 'machine-only fixture bytes\n')
    await fixture.git(target.root, 'add', 'client.md')
    await fixture.git(target.root, 'commit', '-m', 'client update')
    const published = await fixture.git(target.root, 'rev-parse', 'HEAD')
    const outgoing = published
    passed(await request('publish-selected', 'publish', target))
    assert.equal(
      await fixture.git(fixture.bare, 'rev-parse', 'refs/heads/review/mobile'),
      published,
    )
    assert.equal(await fixture.git(fixture.bare, 'rev-parse', 'refs/heads/main'), unrelatedBefore)
    assert.equal(await fixture.git(fixture.bare, 'show', `${published}:client.md`), 'client update')
    assert.equal(
      await readFile(join(target.root, 'machine.local.md'), 'utf8'),
      'machine-only fixture bytes\n',
    )
    await assert.rejects(
      fixture.git(fixture.bare, 'cat-file', '-e', `${published}:machine.local.md`),
    )
    passed(await request('refresh-base', 'fetch', target))
    await writeFile(join(target.root, '.env'), 'protected fixture bytes\n')
    await fixture.git(target.root, 'add', '--force', '.env')
    await fixture.git(target.root, 'commit', '-m', 'historical protected content')
    await rm(join(target.root, '.env'))
    await fixture.git(target.root, 'add', '-u')
    await fixture.git(target.root, 'commit', '-m', 'remove protected content')
    const traffic = fixture.requests.length
    const privacy = await request('reject-hidden-history', 'publish', target)
    refused(privacy)
    assert.equal(privacy.refusal.code, 'protected-content')
    assert.equal(fixture.requests.length, traffic)
    assert.equal(await fixture.git(fixture.bare, 'rev-parse', 'refs/heads/review/mobile'), outgoing)
    const linked = targetFor('linked-reflog')
    passed(await request('linked-reflog-clone', 'acquire', linked))
    const reflog = join(linked.root, '.git/logs/refs/remotes/origin/review/mobile')
    await mkdir(dirname(reflog), { recursive: true })
    const originalLog = await readFile(reflog).catch((error) => {
      if (error.code === 'ENOENT') return Buffer.alloc(0)
      throw error
    })
    const sentinel = join(documents, `unowned-sentinel-${runId}.local.md`)
    await writeFile(sentinel, originalLog)
    await rm(reflog, { force: true })
    await link(sentinel, reflog)
    await fixture.git(fixture.seed, 'fetch', fixture.bare, 'refs/heads/review/mobile')
    await fixture.git(fixture.seed, 'reset', '--hard', 'FETCH_HEAD')
    await writeFile(join(fixture.seed, 'reflog-advance.md'), 'independent server advance\n')
    await fixture.git(fixture.seed, 'add', 'reflog-advance.md')
    await fixture.git(fixture.seed, 'commit', '-m', 'advance reflog')
    await fixture.git(fixture.seed, 'push', fixture.bare, 'HEAD:refs/heads/review/mobile')
    const linkTraffic = fixture.requests.length
    const linkedFetch = await request('linked-reflog-refusal', 'fetch', linked)
    assert.deepEqual(
      await readFile(sentinel),
      originalLog,
      'Fetch modified an unowned hardlink target',
    )
    assert.deepEqual(await readFile(reflog), originalLog)
    refused(linkedFetch)
    assert.equal(fixture.requests.length, linkTraffic)
    assert.equal(
      await fixture.git(linked.root, 'rev-parse', 'refs/remotes/origin/review/mobile'),
      outgoing,
    )
    for (const branch of fixture.protectedBranches) {
      const blocked = targetFor(branch.replace('/', '-'), branch)
      refused(await request(`reject-${branch.replace('/', '-')}`, 'acquire', blocked))
      await assert.rejects(stat(blocked.root), { code: 'ENOENT' })
    }
    const collision = targetFor('collision')
    await mkdir(collision.root)
    await writeFile(join(collision.root, 'user.md'), 'preserve existing bytes')
    refused(await request('existing-content', 'acquire', collision))
    assert.equal(await readFile(join(collision.root, 'user.md'), 'utf8'), 'preserve existing bytes')
    refused(
      await request('bad-auth', 'acquire', targetFor('bad-auth'), {
        token: 'invalid-disposable-token',
      }),
    )
    for (const name of ['missing', 'forbidden', 'drop', 'redirect']) {
      const failed = { ...targetFor(name), remote: `fixture/${name}` }
      refused(
        await request(name, 'acquire', failed, {
          endpoint: `${fixture.origin}/fixture/${name}.git`,
        }),
      )
    }
    assert.equal(fixture.collectorRequests, 0)
    assert.equal(fixture.collectorConnections, 0)
    for (const phase of ['before-publication', 'after-publication']) {
      const interrupted = targetFor(phase)
      const marker = await request(`kill-${phase}`, 'acquire', interrupted, { holdAt: phase })
      const death = await killOwned(marker)
      deaths.push({ name: `acquisition-${phase}`, marker, death })
      if (phase === 'before-publication') {
        await assert.rejects(stat(interrupted.root), { code: 'ENOENT' })
        assert.deepEqual(
          await readFile(join(marker.paths.stage, 'selected.md')),
          await fixture.gitBytes(fixture.bare, 'show', 'refs/heads/review/mobile:selected.md'),
        )
        await writeFile(
          join(marker.paths.stage, 'retained.local.md'),
          'interrupted machine-local bytes',
        )
      }
      const recovered = await request(`recover-${phase}`, 'acquire', interrupted)
      passed(recovered)
      assert.equal(
        await fixture.git(interrupted.root, 'symbolic-ref', 'HEAD'),
        'refs/heads/review/mobile',
      )
      if (phase === 'before-publication')
        assert.equal(
          await readFile(join(interrupted.root, 'retained.local.md'), 'utf8'),
          'interrupted machine-local bytes',
        )
      assert.ok((await readdir(marker.paths.container)).includes('.holi-acquisition.json'))
    }
    const divergence = await fixture.divergentHistory()
    const divergentTarget = targetFor('clean-divergence', divergence.branch)
    passed(await request('clean-divergence-clone', 'acquire', divergentTarget))
    await fixture.git(divergentTarget.root, 'config', 'user.name', 'Local iOS author')
    await fixture.git(divergentTarget.root, 'config', 'user.email', 'ios@example.invalid')
    await writeFile(join(divergentTarget.root, 'local.md'), 'local contribution\n')
    await fixture.git(divergentTarget.root, 'add', 'local.md')
    await fixture.git(divergentTarget.root, 'commit', '-m', 'local independent contribution')
    const localTip = await fixture.git(divergentTarget.root, 'rev-parse', 'HEAD')
    await fixture.git(
      fixture.bare,
      'update-ref',
      'refs/heads/' + divergence.branch,
      divergence.peerTip,
    )
    const merge = await request('clean-divergent-integration', 'integrate', divergentTarget, {
      metadata: {
        message: 'Integrate independent work',
        author: { name: 'Acceptance Author', email: 'acceptance@example.invalid' },
      },
    })
    passed(merge)
    const mergeHead = await fixture.git(divergentTarget.root, 'rev-parse', 'HEAD')
    assert.notEqual(mergeHead, localTip)
    assert.deepEqual(
      (await fixture.git(divergentTarget.root, 'show', '-s', '--format=%P', mergeHead)).split(' '),
      [localTip, divergence.peerTip],
    )
    assert.equal(
      await fixture.git(divergentTarget.root, 'show', '-s', '--format=%an <%ae>%n%s', mergeHead),
      'Acceptance Author <acceptance@example.invalid>\nIntegrate independent work',
    )
    assert.equal(
      await readFile(join(divergentTarget.root, 'local.md'), 'utf8'),
      'local contribution\n',
    )
    assert.equal(
      await readFile(join(divergentTarget.root, 'peer.md'), 'utf8'),
      'peer contribution\n',
    )
    const mergedTree = (await fixture.gitBytes(divergentTarget.root, 'ls-tree', '-rz', mergeHead))
      .toString()
      .split('\0')
      .filter(Boolean)
    const expectedFiles = [
      'assets/binary.bin',
      'local.md',
      'main.md',
      'peer.md',
      'run.sh',
      'selected.md',
    ]
    assert.deepEqual(mergedTree.map((record) => record.match(/\t(.*)$/s)[1]).sort(), expectedFiles)
    const expectedIndex = mergedTree
      .map((record) => {
        const [, mode, blob, path] = record.match(/^([0-9]+) blob ([0-9a-f]+)\t(.*)$/s)
        return `${mode} ${blob} 0\t${path}`
      })
      .sort()
    assert.deepEqual(
      (await fixture.gitBytes(divergentTarget.root, 'ls-files', '--stage', '-z'))
        .toString()
        .split('\0')
        .filter(Boolean)
        .sort(),
      expectedIndex,
    )
    assert.equal(await fixture.git(divergentTarget.root, 'status', '--porcelain'), '')
    await fixture.git(
      fixture.bare,
      'update-ref',
      'refs/heads/' + divergence.branch,
      divergence.base,
    )
    const publicationTarget = targetFor('publish-clean-divergence', divergence.branch)
    await fixture.git(
      fixture.bare,
      'update-ref',
      `refs/heads/${divergence.branch}`,
      divergence.base,
    )
    passed(await request('publish-divergence-clone', 'acquire', publicationTarget))
    await fixture.git(publicationTarget.root, 'config', 'user.name', 'Local iOS author')
    await fixture.git(publicationTarget.root, 'config', 'user.email', 'ios@example.invalid')
    await writeFile(join(publicationTarget.root, 'mobile-tip.md'), 'mobile tip bytes\n')
    await fixture.git(publicationTarget.root, 'add', 'mobile-tip.md')
    await fixture.git(publicationTarget.root, 'commit', '-m', 'mobile publication contribution')
    const mobileTip = await fixture.git(publicationTarget.root, 'rev-parse', 'HEAD')
    await fixture.git(
      fixture.bare,
      'update-ref',
      `refs/heads/${divergence.branch}`,
      divergence.peerTip,
    )
    const publishBefore = fixture.requests.length
    passed(
      await request('publish-clean-divergence', 'publish', publicationTarget, {
        metadata: {
          message: 'Integrate and publish independent work',
          author: { name: 'Acceptance Author', email: 'acceptance@example.invalid' },
        },
      }),
    )
    const publishedMerge = await fixture.git(publicationTarget.root, 'rev-parse', 'HEAD')
    assert.deepEqual(
      (
        await fixture.git(publicationTarget.root, 'show', '-s', '--format=%P', publishedMerge)
      ).split(' '),
      [mobileTip, divergence.peerTip],
    )
    assert.equal(
      await fixture.git(fixture.bare, 'rev-parse', `refs/heads/${divergence.branch}`),
      publishedMerge,
    )
    assert.equal(
      await fixture.git(fixture.bare, 'show', `${publishedMerge}:mobile-tip.md`),
      'mobile tip bytes',
    )
    assert.equal(
      await fixture.git(fixture.bare, 'show', `${publishedMerge}:peer.md`),
      'peer contribution',
    )
    assert.equal(
      await readFile(join(publicationTarget.root, 'mobile-tip.md'), 'utf8'),
      'mobile tip bytes\n',
    )
    assert.equal(
      await readFile(join(publicationTarget.root, 'peer.md'), 'utf8'),
      'peer contribution\n',
    )
    assert.equal(
      await fixture.git(publicationTarget.root, 'write-tree'),
      await fixture.git(publicationTarget.root, 'rev-parse', 'HEAD^{tree}'),
    )
    assert.equal(await fixture.git(publicationTarget.root, 'status', '--porcelain'), '')
    const publicationRequests = fixture.requests.slice(publishBefore)
    assert.ok(publicationRequests.some(({ path }) => path.endsWith('/git-upload-pack')))
    assert.equal(
      publicationRequests.filter(
        ({ path, service, authenticated }) =>
          authenticated && path.endsWith('/info/refs') && service === 'git-receive-pack',
      ).length,
      2,
    )

    const publishConflictHistory = await fixture.retainedHistory()
    const publishConflictRef = `refs/heads/${publishConflictHistory.branch}`
    const publishConflictTarget = targetFor(
      'publish-retained-conflict',
      publishConflictHistory.branch,
    )
    passed(await request('publish-conflict-clone', 'acquire', publishConflictTarget))
    await fixture.git(publishConflictTarget.root, 'config', 'user.name', 'Local iOS author')
    await fixture.git(publishConflictTarget.root, 'config', 'user.email', 'ios@example.invalid')
    await writeFile(join(publishConflictTarget.root, 'note.md'), 'mobile conflict bytes\n')
    await fixture.git(publishConflictTarget.root, 'add', 'note.md')
    await fixture.git(publishConflictTarget.root, 'commit', '-m', 'mobile conflicting contribution')
    const conflictMobileTip = await fixture.git(publishConflictTarget.root, 'rev-parse', 'HEAD')
    await fixture.git(
      fixture.bare,
      'update-ref',
      publishConflictRef,
      publishConflictHistory.incoming,
    )
    const conflictIndexBefore = await readFile(join(publishConflictTarget.root, '.git/index'))
    const conflictBytesBefore = await readFile(join(publishConflictTarget.root, 'note.md'))
    const conflictRequestsBefore = fixture.requests.length
    const conflictPublish = await request(
      'publish-retained-conflict',
      'publish',
      publishConflictTarget,
      {
        metadata: {
          message: 'Must not resolve conflict',
          author: { name: 'Acceptance Author', email: 'acceptance@example.invalid' },
        },
      },
    )
    refused(conflictPublish)
    assert.equal(conflictPublish.refusal?.code, 'retained-merge')
    assert.equal(
      await fixture.git(publishConflictTarget.root, 'rev-parse', 'HEAD'),
      conflictMobileTip,
    )
    assert.equal(
      await fixture.git(fixture.bare, 'rev-parse', publishConflictRef),
      publishConflictHistory.incoming,
    )
    assert.notDeepEqual(
      await readFile(join(publishConflictTarget.root, '.git/index')),
      conflictIndexBefore,
    )
    assert.deepEqual(
      await readFile(join(publishConflictTarget.root, 'note.md')),
      conflictBytesBefore,
    )
    assert.ok(
      (await fixture.git(publishConflictTarget.root, 'ls-files', '--unmerged')).includes('note.md'),
    )
    assert.ok(
      (await lstat(join(publishConflictTarget.root, '.git/holi-integration'))).isDirectory(),
    )
    const conflictStatus = await request(
      'publish-retained-conflict-status',
      'readonly-status',
      publishConflictTarget,
    )
    passed(conflictStatus)
    assert.equal(conflictStatus.status.merge.headOID, conflictMobileTip)
    assert.equal(conflictStatus.status.merge.incomingOID, publishConflictHistory.incoming)
    assert.equal(conflictStatus.status.merge.baseOID, publishConflictHistory.base)
    assert.match(conflictStatus.status.merge.id, /^[0-9a-f-]{36}$/)
    const conflictIndex = (
      await fixture.gitBytes(publishConflictTarget.root, 'ls-files', '--stage', '-z')
    ).toString()
    for (const stage of [1, 2, 3])
      assert.match(conflictIndex, new RegExp(`\\s${stage}\\tnote\\.md(?:\\0|$)`))
    assert.equal(
      fixture.requests
        .slice(conflictRequestsBefore)
        .filter(({ path }) => path.endsWith('/git-receive-pack')).length,
      0,
    )

    const offlineTarget = targetFor('publish-offline-reopen', divergence.branch)
    await fixture.git(
      fixture.bare,
      'update-ref',
      `refs/heads/${divergence.branch}`,
      divergence.base,
    )
    passed(await request('publish-offline-clone', 'acquire', offlineTarget))
    await fixture.git(offlineTarget.root, 'config', 'user.name', 'Local iOS author')
    await fixture.git(offlineTarget.root, 'config', 'user.email', 'ios@example.invalid')
    await writeFile(join(offlineTarget.root, 'offline-mobile.md'), 'offline local bytes\n')
    await fixture.git(offlineTarget.root, 'add', 'offline-mobile.md')
    await fixture.git(offlineTarget.root, 'commit', '-m', 'offline retry contribution')
    const offlineMobileTip = await fixture.git(offlineTarget.root, 'rev-parse', 'HEAD')
    await fixture.git(
      fixture.bare,
      'update-ref',
      `refs/heads/${divergence.branch}`,
      divergence.peerTip,
    )
    const offlineIndex = await readFile(join(offlineTarget.root, '.git/index'))
    const offlineBytes = await readFile(join(offlineTarget.root, 'offline-mobile.md'))
    const offlineRemoteTip = await fixture.git(
      fixture.bare,
      'rev-parse',
      `refs/heads/${divergence.branch}`,
    )
    await fixture.offline()
    const offlineTraffic = fixture.requests.length
    try {
      refused(await request('publish-offline-attempt', 'publish', offlineTarget))
      assert.equal(await fixture.git(offlineTarget.root, 'rev-parse', 'HEAD'), offlineMobileTip)
      assert.deepEqual(await readFile(join(offlineTarget.root, '.git/index')), offlineIndex)
      assert.deepEqual(await readFile(join(offlineTarget.root, 'offline-mobile.md')), offlineBytes)
      assert.equal(
        await fixture.git(fixture.bare, 'rev-parse', `refs/heads/${divergence.branch}`),
        offlineRemoteTip,
      )
      passed(
        await request('publish-offline-reopen', 'reopen', offlineTarget, {
          offlineCredential: true,
        }),
      )
      assert.equal(fixture.requests.length, offlineTraffic)
      assert.equal(await fixture.git(offlineTarget.root, 'rev-parse', 'HEAD'), offlineMobileTip)
      assert.deepEqual(await readFile(join(offlineTarget.root, '.git/index')), offlineIndex)
      assert.deepEqual(await readFile(join(offlineTarget.root, 'offline-mobile.md')), offlineBytes)
    } finally {
      await fixture.online()
    }
    passed(
      await request('publish-offline-retry', 'publish', offlineTarget, {
        metadata: {
          message: 'Retry publication after reopen',
          author: { name: 'Acceptance Author', email: 'acceptance@example.invalid' },
        },
      }),
    )
    const offlineMerge = await fixture.git(offlineTarget.root, 'rev-parse', 'HEAD')
    assert.deepEqual(
      (await fixture.git(offlineTarget.root, 'show', '-s', '--format=%P', offlineMerge)).split(' '),
      [offlineMobileTip, divergence.peerTip],
    )
    assert.equal(
      await fixture.git(fixture.bare, 'rev-parse', `refs/heads/${divergence.branch}`),
      offlineMerge,
    )
    assert.equal(await fixture.git(offlineTarget.root, 'status', '--porcelain'), '')
    await writeFile(
      join(artifacts, 'managed-publication-recovery.json'),
      JSON.stringify(
        {
          runId,
          clean: { mobileTip, peerTip: divergence.peerTip, publishedMerge },
          conflict: {
            head: conflictMobileTip,
            incoming: publishConflictHistory.incoming,
            merge: conflictStatus.status.merge,
            refusal: conflictPublish.refusal.code,
          },
          offline: { localTip: offlineMobileTip, publishedMerge: offlineMerge },
        },
        null,
        2,
      ),
    )

    await fixture.git(
      fixture.bare,
      'update-ref',
      `refs/heads/${divergence.branch}`,
      divergence.base,
    )
    const crashTarget = targetFor('divergent-crash', divergence.branch)
    passed(await request('divergent-crash-clone', 'acquire', crashTarget))
    await fixture.git(crashTarget.root, 'config', 'user.name', 'Local iOS author')
    await fixture.git(crashTarget.root, 'config', 'user.email', 'ios@example.invalid')
    await writeFile(join(crashTarget.root, 'local.md'), 'local crash contribution\n')
    await fixture.git(crashTarget.root, 'add', 'local.md')
    await fixture.git(crashTarget.root, 'commit', '-m', 'local before merge death')
    const crashLocal = await fixture.git(crashTarget.root, 'rev-parse', 'HEAD')
    await fixture.git(
      fixture.bare,
      'update-ref',
      'refs/heads/' + divergence.branch,
      divergence.peerTip,
    )
    const crashMarker = await request('divergent-merge-death', 'integrate', crashTarget, {
      metadata: {
        message: 'Recover divergent merge',
        author: { name: 'Acceptance Author', email: 'acceptance@example.invalid' },
      },
      holdAt: 'staged',
    })
    const mergeDeath = await killOwned(crashMarker)
    deaths.push({ name: 'divergent-merge', marker: crashMarker, death: mergeDeath })
    await fixture.offline()
    const mergeTraffic = fixture.requests.length
    try {
      passed(await request('divergent-offline-recovery', 'reopen', crashTarget))
      const recoveredHead = await fixture.git(crashTarget.root, 'rev-parse', 'HEAD')
      assert.deepEqual(
        (await fixture.git(crashTarget.root, 'show', '-s', '--format=%P', recoveredHead)).split(
          ' ',
        ),
        [crashLocal, divergence.peerTip],
      )
      assert.equal(
        await readFile(join(crashTarget.root, 'local.md'), 'utf8'),
        'local crash contribution\n',
      )
      assert.equal(await readFile(join(crashTarget.root, 'peer.md'), 'utf8'), 'peer contribution\n')
      assert.equal(
        await fixture.git(crashTarget.root, 'write-tree'),
        await fixture.git(crashTarget.root, 'rev-parse', 'HEAD^{tree}'),
      )
      assert.equal(await fixture.git(crashTarget.root, 'status', '--porcelain'), '')
      assert.equal(fixture.requests.length, mergeTraffic)
      await writeFile(
        join(artifacts, 'managed-divergent-recovery.json'),
        JSON.stringify(
          { runId, crashLocal, incoming: divergence.peerTip, recoveredHead, death: mergeDeath },
          null,
          2,
        ),
      )
    } finally {
      await fixture.online()
    }
    const history = await fixture.integrationHistory()
    const remoteRef = `refs/heads/${history.branch}`
    const lockPaths = [
      'index.lock',
      'HEAD.lock',
      'config.lock',
      'packed-refs.lock',
      `${remoteRef}.lock`,
      `refs/remotes/origin/${history.branch}.lock`,
      'holi-managed.json.lock',
      `logs/${remoteRef}.lock`,
      'logs/HEAD.lock',
    ]
    const publicationPaths = ['index', remoteRef, `logs/${remoteRef}`, 'logs/HEAD']
    const preservedPaths = ['HEAD', 'config', 'holi-managed.json', 'info/acceptance-note']
    const snapshot = async (root, skipGit = false) => {
      const entries = []
      const visit = async (relative) => {
        const path = join(root, relative)
        const info = await lstat(path)
        const entry = { path: relative, ino: String(info.ino), mode: info.mode }
        if (info.isSymbolicLink()) entry.link = await readlink(path)
        else if (info.isFile())
          entry.sha256 = createHash('sha256')
            .update(await readFile(path))
            .digest('hex')
        entries.push(entry)
        if (info.isDirectory())
          for (const name of (await readdir(path)).sort()) {
            if (skipGit && !relative && name === '.git') continue
            await visit(relative ? `${relative}/${name}` : name)
          }
      }
      await visit('')
      return entries
    }
    const assertImage = async (target, oid) => {
      assert.equal(await fixture.git(target.root, 'rev-parse', 'HEAD'), oid)
      assert.equal(await fixture.git(target.root, 'symbolic-ref', 'HEAD'), remoteRef)
      assert.equal(await fixture.git(target.root, 'diff', '--name-only', oid, '--'), '')
      assert.equal(await fixture.git(target.root, 'status', '--porcelain'), '')
      const tree = (await fixture.gitBytes(fixture.bare, 'ls-tree', '-rz', oid))
        .toString()
        .split('\0')
        .filter(Boolean)
      const expectedIndex = []
      for (const record of tree) {
        const [, mode, blob, path] = record.match(/^([0-9]+) blob ([0-9a-f]+)\t(.*)$/s) ?? []
        assert.ok(path, `Unsupported fixture tree entry: ${record}`)
        expectedIndex.push(`${mode} ${blob} 0\t${path}`)
        assert.deepEqual(
          await readFile(join(target.root, path)),
          await fixture.gitBytes(fixture.bare, 'cat-file', 'blob', blob),
        )
        assert.equal(
          (await stat(join(target.root, path))).mode & 0o111,
          mode === '100755' ? 0o111 : 0,
        )
      }
      const actualIndex = (await fixture.gitBytes(target.root, 'ls-files', '--stage', '-z'))
        .toString()
        .split('\0')
        .filter(Boolean)
      assert.deepEqual(actualIndex.sort(), expectedIndex.sort())
      if (oid === history.tip) {
        await assert.rejects(lstat(join(target.root, 'main.md')), { code: 'ENOENT' })
        assert.equal(
          await readFile(join(target.root, 'flip-dir'), 'utf8'),
          'nested directory became file\n',
        )
        assert.equal(
          await readFile(join(target.root, 'flip-file/deep/new.md'), 'utf8'),
          'ancestor became nested file\n',
        )
        for (const log of [`logs/${remoteRef}`, 'logs/HEAD']) {
          const lines = (await readFile(join(target.root, '.git', log), 'utf8')).trim().split('\n')
          const fields = lines.at(-1).split(' ')
          assert.equal(fields[0], history.base)
          assert.equal(fields[1], history.tip)
        }
      }
      for (const path of lockPaths)
        await assert.rejects(lstat(join(target.root, '.git', path)), { code: 'ENOENT' })
    }
    const freshReceiver = async (name) => {
      await fixture.git(fixture.bare, 'update-ref', remoteRef, history.base)
      const target = targetFor(`interrupt-${name}`, history.branch)
      const acquired = await request(`${name}-clone`, 'acquire', target)
      passed(acquired)
      await assertImage(target, history.base)
      await mkdir(join(target.root, '.git/info'), { recursive: true })
      await writeFile(join(target.root, '.git/info/acceptance-note'), 'unrelated metadata stays\n')
      await writeFile(
        join(target.root, '.git/refs/heads/acceptance-unrelated'),
        `${history.base}\n`,
      )
      for (const path of [`logs/${remoteRef}`, 'logs/HEAD']) {
        const log = join(target.root, '.git', path)
        await mkdir(dirname(log), { recursive: true })
        try {
          await writeFile(
            log,
            `${'0'.repeat(40)} ${history.base} Fixture <fixture@example.invalid> 1700000000 +0000\tclone baseline\n`,
            { flag: 'wx' },
          )
        } catch (error) {
          if (error.code !== 'EEXIST') throw error
        }
      }
      const preserved = await Promise.all(
        preservedPaths.map((path) => readFile(join(target.root, '.git', path))),
      )
      await fixture.git(fixture.seed, 'push', fixture.bare, `${history.tip}:${remoteRef}`)
      return { target, nativeId: acquired.identity.nativeId, preserved }
    }
    const assertPreserved = async ({ target, preserved }) => {
      for (let i = 0; i < preservedPaths.length; i++)
        assert.deepEqual(await readFile(join(target.root, '.git', preservedPaths[i])), preserved[i])
    }
    const retainedIndependent = (entries) =>
      entries.filter(
        ({ path }) =>
          path !== '.git/holi-integration' &&
          !path.startsWith('.git/holi-integration/') &&
          path !== '.git/holi-integration-reclaim.json',
      )
    const retainedHistory = publishConflictHistory
    const mergeMetadata = {
      message: 'Retain independent conflicts',
      author: { name: 'Acceptance Author', email: 'acceptance@example.invalid' },
    }
    const retainedRef = `refs/heads/${retainedHistory.branch}`
    const freshRetained = async (name, history = retainedHistory) => {
      const ref = `refs/heads/${history.branch}`
      await fixture.git(fixture.bare, 'update-ref', ref, history.ours)
      const target =
        name === 'discovery'
          ? coordinatorTarget('retained-discovery', history.branch)
          : targetFor(`retained-${name}`, history.branch)
      const acquired =
        name === 'discovery'
          ? await coordinatorRequest(`retained-${name}-clone`, 'acquire', target)
          : await request(`retained-${name}-clone`, 'acquire', target)
      passed(acquired)
      const originalIndex = await readFile(join(target.root, '.git/index'))
      const guarded = await Promise.all(
        ['HEAD', 'config', 'holi-managed.json', ref, 'logs/HEAD', `logs/${ref}`].map(
          async (path) => ({
            path,
            bytes: await readFile(join(target.root, '.git', path)).catch((error) => {
              if (error.code === 'ENOENT') return null
              throw error
            }),
          }),
        ),
      )
      await fixture.git(fixture.bare, 'update-ref', ref, history.incoming, history.ours)
      return { target, history, originalIndex, guarded, nativeId: acquired.identity.nativeId }
    }
    const assertRetainedGuards = async ({ target, history, guarded }) => {
      assert.equal(await fixture.git(target.root, 'rev-parse', 'HEAD'), history.ours)
      for (const { path, bytes } of guarded) {
        if (bytes === null)
          await assert.rejects(lstat(join(target.root, '.git', path)), { code: 'ENOENT' })
        else assert.deepEqual(await readFile(join(target.root, '.git', path)), bytes)
      }
    }
    const assertRetained = async (receiver, expectedId) => {
      const { target } = receiver
      const status = await request('retained-semantic-status', 'readonly-status', target)
      passed(status)
      const merge = status.status.merge
      assert.ok(merge && /^[0-9a-f-]{36}$/i.test(merge.id))
      assert.deepEqual(
        { ...merge, id: null },
        {
          id: null,
          headOID: retainedHistory.ours,
          incomingOID: retainedHistory.incoming,
          baseOID: retainedHistory.base,
        },
      )
      if (expectedId) assert.equal(merge.id, expectedId)
      for (const path of ['note.md', 'conflict.bin', 'added.md'])
        assert.ok(status.status.changes.some((change) => change.path === path && change.conflict))
      const index = (await fixture.gitBytes(target.root, 'ls-files', '--stage', '-z'))
        .toString()
        .split('\0')
        .filter(Boolean)
        .sort()
      assert.deepEqual(index, retainedHistory.index)
      for (const { blob, path, mode, stage } of retainedHistory.stages) {
        assert.deepEqual(
          await fixture.gitBytes(target.root, 'cat-file', 'blob', blob),
          await fixture.gitBytes(fixture.bare, 'cat-file', 'blob', blob),
        )
        assert.ok(index.includes(`${mode} ${blob} ${stage}\t${path}`))
      }
      for (const { path, blob, mode } of retainedHistory.oursEntries) {
        assert.deepEqual(
          await readFile(join(target.root, path)),
          await fixture.gitBytes(fixture.bare, 'cat-file', 'blob', blob),
        )
        assert.equal(
          (await stat(join(target.root, path))).mode & 0o111,
          mode === '100755' ? 0o111 : 0,
        )
      }
      await assert.rejects(lstat(join(target.root, 'absent.md')), { code: 'ENOENT' })
      assert.equal(await readFile(join(target.root, 'clean.md'), 'utf8'), 'incoming clean\n')
      for (const path of ['index.lock', 'HEAD.lock', `${retainedRef}.lock`])
        await assert.rejects(lstat(join(target.root, '.git', path)), { code: 'ENOENT' })
      await assertRetainedGuards(receiver)
      return merge.id
    }
    const assertAborted = async (receiver, exact = true) => {
      if (exact)
        assert.deepEqual(
          await readFile(join(receiver.target.root, '.git/index')),
          receiver.originalIndex,
        )
      const status = await request('retained-aborted-status', 'readonly-status', receiver.target)
      passed(status)
      assert.equal(status.status.merge, null)
      assert.equal(await fixture.git(receiver.target.root, 'ls-files', '--unmerged'), '')
      await assert.rejects(lstat(join(receiver.target.root, 'clean.md')), { code: 'ENOENT' })
      for (const { path, blob } of retainedHistory.oursEntries.filter(
        ({ path }) => exact || path !== 'selected.md',
      ))
        assert.deepEqual(
          await readFile(join(receiver.target.root, path)),
          await fixture.gitBytes(fixture.bare, 'cat-file', 'blob', blob),
        )
      await assertRetainedGuards(receiver)
    }
    const recordRetained = async (result) => {
      retainedMerges.push(result)
      await writeFile(
        join(artifacts, 'managed-retained-merges.json'),
        JSON.stringify({ runId, history: retainedHistory, retainedMerges }, null, 2),
      )
    }
    const retainedPilot = await freshRetained('discovery')
    const retainedPublication = await request(
      'retained-discovery',
      'integrate',
      retainedPilot.target,
      { metadata: mergeMetadata },
    )
    passed(retainedPublication)
    const pilotMergeId = await assertRetained(retainedPilot)
    let retainedAbortCheckpoints
    await fixture.offline()
    const retainedTraffic = fixture.requests.length
    try {
      const coordinatorRetainedIndex = await readFile(join(retainedPilot.target.root, '.git/index'))
      const retainedBindingPath = join(retainedPilot.target.root, '.git/holi-managed.json')
      const retainedBinding = await readFile(retainedBindingPath)
      const retainedWorking = await readFile(join(retainedPilot.target.root, 'note.md'))
      await writeFile(
        retainedBindingPath,
        JSON.stringify({ ...JSON.parse(retainedBinding), remote: 'wrong/retained' }),
      )
      try {
        refused(
          await coordinatorRequest(
            'coordinator-retained-identity-refusal',
            'open',
            retainedPilot.target,
            { offlineCredential: true },
          ),
        )
        const listed = await coordinatorRequest(
          'coordinator-retained-selection-preserved',
          'list',
          retainedPilot.target,
          { offlineCredential: true },
        )
        passed(listed)
        assert.deepEqual(listed.selection, selectionOf(retainedPilot.target))
        assert.deepEqual(
          await readFile(join(retainedPilot.target.root, '.git/index')),
          coordinatorRetainedIndex,
        )
        assert.deepEqual(
          await readFile(join(retainedPilot.target.root, 'note.md')),
          retainedWorking,
        )
      } finally {
        await writeFile(retainedBindingPath, retainedBinding)
      }

      const coordinatorRetained = await coordinatorRequest(
        'coordinator-retained-open',
        'open',
        retainedPilot.target,
        { offlineCredential: true },
      )
      passed(coordinatorRetained)
      assert.equal(coordinatorRetained.identity.nativeId, retainedPilot.nativeId)
      assert.deepEqual(
        await readFile(join(retainedPilot.target.root, '.git/index')),
        coordinatorRetainedIndex,
      )
      const coordinatorRetainedRestore = await coordinatorRequest(
        'coordinator-retained-restore',
        'restore',
        retainedPilot.target,
        { offlineCredential: true },
      )
      passed(coordinatorRetainedRestore)
      assert.equal(coordinatorRetainedRestore.identity.nativeId, retainedPilot.nativeId)
      const reopened = await request('retained-offline-reopen', 'reopen', retainedPilot.target)
      passed(reopened)
      assert.equal(reopened.identity.nativeId, retainedPilot.nativeId)
      await assertRetained(retainedPilot, pilotMergeId)
      const read = await request('retained-storage-read', 'storage-read', retainedPilot.target, {
        path: 'note.md',
      })
      passed(read)
      assert.deepEqual(read.document.bytes, [...Buffer.from('ours text\n')])
      const binaryRead = await request(
        'retained-binary-read',
        'storage-read',
        retainedPilot.target,
        { path: 'conflict.bin' },
      )
      passed(binaryRead)
      assert.deepEqual(binaryRead.document.bytes, [0, 3, 2, 255])
      for (const path of ['.git/index', '.env', 'USER.local.md']) {
        refused(
          await request('retained-protected-read', 'storage-read', retainedPilot.target, { path }),
        )
        refused(
          await request('retained-protected-save', 'storage-save', retainedPilot.target, {
            path,
            bytes: [65],
          }),
        )
      }
      const saved = await request('retained-storage-save', 'storage-save', retainedPilot.target, {
        path: 'selected.md',
        bytes: [...Buffer.from('authorized newer save\n')],
      })
      passed(saved)
      assert.deepEqual(saved.document.bytes, [...Buffer.from('authorized newer save\n')])
      passed(await request('retained-reopen-after-save', 'reopen', retainedPilot.target))
      assert.equal(
        await readFile(join(retainedPilot.target.root, 'selected.md'), 'utf8'),
        'authorized newer save\n',
      )
      const savedStatus = await request(
        'retained-status-after-save',
        'readonly-status',
        retainedPilot.target,
      )
      passed(savedStatus)
      assert.equal(savedStatus.status.merge.id, pilotMergeId)
      await fixture.git(retainedPilot.target.root, 'add', 'selected.md')
      await writeFile(join(retainedPilot.target.root, 'selected.md'), 'newer unstaged save\n')
      refusedByRetainedMerge(
        await requestOrdinary('retained-ordinary-commit', 'commit', retainedPilot.target, {
          metadata: mergeMetadata,
        }),
      )
      const inverse = await request(
        'retained-abort-discovery',
        'abort-merge',
        retainedPilot.target,
        { mergeId: pilotMergeId },
      )
      passed(inverse)
      await assertAborted(retainedPilot, false)
      assert.equal(
        await fixture.git(retainedPilot.target.root, 'show', ':selected.md'),
        'authorized newer save',
      )
      assert.equal(
        await readFile(join(retainedPilot.target.root, 'selected.md'), 'utf8'),
        'newer unstaged save\n',
      )
      passed(
        await request('retained-abort-again', 'abort-merge', retainedPilot.target, {
          mergeId: pilotMergeId,
        }),
      )
      assert.equal(fixture.requests.length, retainedTraffic)
      await recordRetained({
        name: 'offline-storage-and-unrelated-edits',
        mergeId: pilotMergeId,
        offline: true,
      })
      retainedAbortCheckpoints = inverse.nativeCheckpoints
    } finally {
      await fixture.online()
    }
    const refusalCases = [
      'working-overlap',
      'conflict-save',
      'index-overlap',
      'working-inode',
      'index-inode',
      'foreign-lock',
      'wrong-merge',
      'external-staging',
      'protected-child',
      'transaction-replaced',
      'git-replaced',
      'root-replaced',
      'path-alias',
    ]
    for (const mutation of refusalCases) {
      const receiver = await freshRetained(mutation)
      const { target } = receiver
      passed(await request(`retain-${mutation}`, 'integrate', target, { metadata: mergeMetadata }))
      const mergeId = await assertRetained(receiver)
      const clean = join(target.root, 'clean.md')
      if (mutation === 'working-overlap') await writeFile(clean, 'newer overlapping edit\n')
      if (mutation === 'conflict-save') {
        passed(
          await request('retained-save-conflict', 'storage-save', target, {
            path: 'note.md',
            bytes: [...Buffer.from('newer conflict edit\n')],
          }),
        )
        assert.deepEqual(
          (await fixture.gitBytes(target.root, 'ls-files', '--stage', '-z'))
            .toString()
            .split('\0')
            .filter(Boolean)
            .sort(),
          retainedHistory.index,
        )
      }
      if (mutation === 'index-overlap') {
        await writeFile(clean, 'newer staged overlap\n')
        await fixture.git(target.root, 'add', 'clean.md')
        await writeFile(clean, 'incoming clean\n')
      }
      if (mutation === 'working-inode' || mutation === 'index-inode') {
        const path = mutation === 'working-inode' ? clean : join(target.root, '.git/index')
        const bytes = await readFile(path)
        await rename(path, `${path}.retained`)
        await writeFile(path, bytes)
      }
      if (mutation === 'foreign-lock')
        await writeFile(join(target.root, '.git/index.lock'), 'foreign lock\n')
      if (mutation === 'external-staging') {
        await fixture.git(target.root, 'add', '-A')
        assert.equal(await fixture.git(target.root, 'ls-files', '--unmerged'), '')
      }
      let extra
      if (['protected-child', 'transaction-replaced'].includes(mutation)) {
        const base = join(target.root, '.git/holi-integration')
        const names = (await readdir(base)).filter((name) => /^txn-/.test(name))
        assert.equal(names.length, 1)
        const transaction = join(base, names[0])
        if (mutation === 'protected-child') {
          extra = join(transaction, 'private.local.md')
          metadataOnlyPaths.add(extra)
          await writeFile(extra, 'protected fixture ownership sentinel\n')
        } else {
          extra = `${transaction}.retained`
          await rename(transaction, extra)
          await cp(extra, transaction, { recursive: true })
        }
      }
      if (['git-replaced', 'root-replaced'].includes(mutation)) {
        const path = mutation === 'git-replaced' ? join(target.root, '.git') : target.root
        extra = `${path}.retained`
        ownedRoots.add(extra)
        metadataOnlyPaths.add(extra)
        await rename(path, extra)
        await cp(extra, path, { recursive: true })
      }
      if (mutation === 'path-alias') {
        extra = `${clean}.retained`
        await rename(clean, extra)
        await symlink(extra, clean)
      }
      const before = retainedIndependent(await snapshot(target.root))
      const extraBefore = extra ? await snapshot(extra) : undefined
      await fixture.offline()
      const traffic = fixture.requests.length
      try {
        if (mutation === 'external-staging')
          refusedByRetainedMerge(
            await requestOrdinary('retained-staged-commit', 'commit', target, {
              metadata: mergeMetadata,
            }),
          )
        else
          for (let repeat = 0; repeat < 2; repeat++)
            refused(
              await request(`retained-refuse-${repeat}`, 'abort-merge', target, {
                mergeId:
                  mutation === 'wrong-merge' ? '00000000-0000-4000-8000-000000000000' : mergeId,
              }),
            )
        assert.deepEqual(retainedIndependent(await snapshot(target.root)), before)
        if (extra) assert.deepEqual(await snapshot(extra), extraBefore)
        if (
          !['protected-child', 'transaction-replaced', 'git-replaced', 'root-replaced'].includes(
            mutation,
          )
        ) {
          const status = await request('retained-refusal-semantic', 'readonly-status', target)
          if (mutation === 'path-alias') refused(status)
          else {
            passed(status)
            assert.equal(status.status.merge.id, mergeId)
          }
          passed(
            await request('retained-refusal-readable', 'storage-read', target, {
              path: 'selected.md',
            }),
          )
          passed(await request('retained-refusal-reopen', 'reopen', target))
          assert.deepEqual(retainedIndependent(await snapshot(target.root)), before)
        }
        assert.equal(fixture.requests.length, traffic)
        await recordRetained({
          name: mutation,
          expected: 'preserved-refusal',
          mergeId,
          offline: true,
        })
      } finally {
        await fixture.online()
      }
    }
    const retainedCases = selectIOSRetainedCases(
      retainedPublication.nativeCheckpoints,
      retainedAbortCheckpoints,
    )
    await writeFile(
      join(artifacts, 'managed-retained-plan.json'),
      JSON.stringify(
        { runId, history: retainedHistory, iosPhysicalDeaths: retainedCases },
        null,
        2,
      ),
    )
    for (const scenario of retainedCases) {
      const receiver = await freshRetained(`death-${scenario.name}`)
      const { target } = receiver
      let mergeId
      if (scenario.action === 'abort-merge') {
        passed(
          await request('retained-before-abort-death', 'integrate', target, {
            metadata: mergeMetadata,
          }),
        )
        mergeId = await assertRetained(receiver)
      }
      const interruptRetained = async (action, window) => {
        const marker = await request(`retained-kill-${scenario.name}`, action, target, {
          metadata: mergeMetadata,
          mergeId,
          holdAt: window.phase,
          holdPath: window.path,
        })
        const death = await killOwned(marker)
        assert.ok(death.deathObservedAt < marker.holdDeadline)
        deaths.push({ name: `retained-${scenario.name}`, marker, death })
        await writeFile(
          join(artifacts, 'managed-retained-deaths.json'),
          JSON.stringify(
            { runId, deaths: deaths.filter(({ name }) => name.startsWith('retained-')) },
            null,
            2,
          ),
        )
        return { marker, death }
      }
      const initial = await interruptRetained(
        scenario.initial ? 'integrate' : scenario.action,
        scenario.initial ?? scenario,
      )
      await fixture.offline()
      const traffic = fixture.requests.length
      try {
        let interruption = initial
        if (scenario.initial) {
          refused(await request('retained-cold-pending', 'readonly-status', target))
          interruption = await interruptRetained('reopen', scenario)
          assert.notEqual(interruption.death.pid, initial.death.pid)
        }
        const statusBefore = await snapshot(target.root)
        const status = await request('retained-death-readonly', 'readonly-status', target)
        if (scenario.phase === 'settled') passed(status)
        else {
          refused(status)
          assert.equal(status.refusal.code, 'recovery-needed')
        }
        assert.deepEqual(await snapshot(target.root), statusBefore)
        const recovered = await request('retained-cold-recover', 'reopen', target)
        passed(recovered)
        assert.equal(recovered.identity.nativeId, receiver.nativeId)
        if (scenario.action === 'abort-merge') {
          await assertAborted(receiver)
          passed(
            await request('retained-recovered-abort-again', 'abort-merge', target, { mergeId }),
          )
        } else {
          mergeId = await assertRetained(receiver)
          passed(
            await request('retained-recovered-read', 'storage-read', target, { path: 'note.md' }),
          )
          passed(await request('retained-cold-repeat', 'reopen', target))
          await assertRetained(receiver, mergeId)
          passed(await request('retained-recovered-abort', 'abort-merge', target, { mergeId }))
          await assertAborted(receiver)
          const abortedImage = retainedIndependent(await snapshot(target.root))
          passed(
            await request('retained-recovered-repeat-abort', 'abort-merge', target, { mergeId }),
          )
          assert.deepEqual(retainedIndependent(await snapshot(target.root)), abortedImage)
        }
        assert.equal(fixture.requests.length, traffic)
        await recordRetained({
          name: scenario.name,
          expected: scenario.action === 'abort-merge' ? 'aborted' : 'retained-then-aborted',
          mergeId,
          offline: true,
          interruption,
          ...(scenario.initial ? { initial } : {}),
        })
      } finally {
        await fixture.online()
      }
    }
    const completionMetadata = { ...mergeMetadata, message: 'Complete acknowledged fixture merge' }
    const unknownConsent = '10000000-0000-4000-8000-000000000000'
    const renameHistory = await fixture.retainedRenameHistory()
    const resolutions = {
      mixed: await fixture.retainedResolution(retainedHistory, 'mixed'),
      rename: await fixture.retainedResolution(renameHistory, 'rename'),
      empty: await fixture.retainedResolution(renameHistory, 'empty'),
    }
    const protectedBytes = Buffer.from('protected fixture content\n')
    const namesOrEmpty = (path) =>
      readdir(path).catch((error) => {
        if (error.code === 'ENOENT') return []
        throw error
      })
    const nullIfMissing = (path) =>
      readFile(path).catch((error) => {
        if (error.code === 'ENOENT') return null
        throw error
      })
    const completionReceiver = async (name, variant = 'mixed') => {
      const history = variant === 'mixed' ? retainedHistory : renameHistory
      const receiver = await freshRetained(`completion-${name}`, history)
      const { target } = receiver
      passed(await request(`retain-for-${name}`, 'integrate', target, { metadata: mergeMetadata }))
      const status = await request(`retained-for-${name}`, 'readonly-status', target)
      passed(status)
      const merge = status.status.merge
      assert.match(merge?.id ?? '', /^[0-9a-f-]{36}$/i)
      assert.deepEqual(merge, {
        id: merge.id,
        headOID: history.ours,
        incomingOID: history.incoming,
        baseOID: history.base,
      })
      if (variant !== 'mixed') {
        const conflicted = await fixture.git(target.root, 'ls-files', '--unmerged')
        for (const path of ['original-name.md', 'ours-name.md', 'theirs-name.md'])
          assert.ok(
            conflicted.split('\n').some((record) => record.endsWith(`\t${path}`)),
            path,
          )
      }
      await assertRetainedGuards(receiver)
      await writeFile(join(target.root, '.env'), protectedBytes)
      await resolutions[variant].apply(target.root)
      return { ...receiver, mergeId: merge.id, resolution: resolutions[variant] }
    }
    const assertAcknowledgedIndex = async ({ target, resolution }) => {
      const records = (await fixture.gitBytes(target.root, 'ls-files', '--stage', '-z'))
        .toString()
        .split('\0')
        .filter(Boolean)
      assert.deepEqual(
        records,
        resolution.treeRecords.map((record) => record.replace(/ blob ([0-9a-f]{40})\t/, ' $1 0\t')),
      )
      assert.equal(await fixture.git(target.root, 'ls-files', '--unmerged'), '')
    }
    const acknowledge = async (receiver) => {
      const { target, mergeId, resolution } = receiver
      const working = await snapshot(target.root, true)
      const answer = await request('acknowledge-resolution', 'acknowledge-merge', target, {
        mergeId,
        resultEntries: resolution.entries,
      })
      passed(answer)
      const { acknowledgmentId } = answer.result
      assert.match(acknowledgmentId, /^[0-9a-f-]{36}$/i)
      assert.deepEqual(answer.result, {
        acknowledgmentId,
        mergeId,
        resultTreeOID: resolution.treeOID,
      })
      await assertAcknowledgedIndex(receiver)
      await assertRetainedGuards(receiver)
      assert.deepEqual(await snapshot(target.root, true), working)
      return acknowledgmentId
    }
    const complete = ({ target, mergeId }, acknowledgmentId, options = {}) =>
      request('complete-resolution', 'complete-merge', target, {
        metadata: completionMetadata,
        mergeId,
        acknowledgmentId,
        ...options,
      })
    const assertCommit = async ({ target, history, resolution }, commitOID) => {
      assert.match(commitOID, /^[a-f0-9]{40}$/)
      const [treeOID, parents, message, name, email] = (
        await fixture.git(target.root, 'show', '-s', '--format=%T%n%P%n%s%n%an%n%ae', commitOID)
      ).split('\n')
      assert.equal(treeOID, resolution.treeOID)
      assert.deepEqual(parents.split(' '), [history.ours, history.incoming])
      assert.equal(message, completionMetadata.message)
      assert.deepEqual({ name, email }, completionMetadata.author)
      const actual = (await fixture.gitBytes(target.root, 'ls-tree', '-rz', commitOID))
        .toString()
        .split('\0')
        .filter(Boolean)
      assert.deepEqual(actual, resolution.treeRecords)
      for (const [path, bytes] of Object.entries(resolution.bytes))
        assert.deepEqual(await fixture.gitBytes(target.root, 'show', `${commitOID}:${path}`), bytes)
      return {
        outcome: 'completed',
        treeOID,
        branch: history.branch,
        commitOID,
        parentOIDs: parents.split(' '),
      }
    }
    const completionImage = ({ target }) =>
      Promise.all(
        ['index', 'logs/HEAD', `logs/refs/heads/${target.branch}`].map((path) =>
          nullIfMissing(join(target.root, '.git', path)),
        ),
      )
    const assertRetiredMerge = async ({ target }) => {
      const status = await request('completed-merge-status', 'readonly-status', target)
      passed(status)
      assert.equal(status.status.merge, null)
      const gitRoot = join(target.root, '.git')
      for (const namespace of ['holi-integration', 'holi-commit']) {
        assert.deepEqual(await namesOrEmpty(join(gitRoot, namespace)), [])
        await assert.rejects(lstat(join(gitRoot, `${namespace}-reclaim.json`)), { code: 'ENOENT' })
      }
      for (const path of [
        'MERGE_HEAD',
        'index.lock',
        'HEAD.lock',
        `refs/heads/${target.branch}.lock`,
        'logs/HEAD.lock',
        `logs/refs/heads/${target.branch}.lock`,
      ])
        await assert.rejects(lstat(join(gitRoot, path)), { code: 'ENOENT' })
    }
    const assertCompleted = async (receiver, commitOID, working) => {
      const { target, history, guarded } = receiver
      assert.equal(await fixture.git(target.root, 'rev-parse', 'HEAD'), commitOID)
      assert.equal(
        await fixture.git(target.root, 'symbolic-ref', 'HEAD'),
        `refs/heads/${history.branch}`,
      )
      const result = await assertCommit(receiver, commitOID)
      await assertAcknowledgedIndex(receiver)
      for (const { path, bytes } of guarded) {
        if (path === `refs/heads/${history.branch}`) continue
        const after = await readFile(join(target.root, '.git', path))
        if (path.startsWith('logs/')) {
          const beforeLength = bytes?.length ?? 0
          assert.deepEqual(after.subarray(0, beforeLength), bytes ?? Buffer.alloc(0))
          const suffix = after.subarray(beforeLength).toString()
          assert.ok(suffix.startsWith(`${history.ours} ${commitOID} `))
          assert.match(suffix, /^[^\n]+\n$/)
        } else assert.deepEqual(after, bytes)
      }
      await assertRetiredMerge(receiver)
      assert.deepEqual(await snapshot(target.root, true), working)
      assert.deepEqual(await readFile(join(target.root, '.env')), protectedBytes)
      return result
    }
    const offline = async (action) => {
      await fixture.offline()
      const traffic = fixture.requests.length
      try {
        assert.equal(fixture.available, false)
        const result = await action()
        assert.equal(
          fixture.requests.length,
          traffic,
          'Offline merge operation used fixture traffic',
        )
        return result
      } finally {
        await fixture.online()
      }
    }
    const recordCompletion = async (name, receiver, evidence) => {
      completedMerges.push({
        name,
        mergeId: receiver.mergeId,
        nativeId: receiver.nativeId,
        offline: true,
        ...evidence,
      })
      await writeFile(
        join(artifacts, 'managed-merge-completions.json'),
        JSON.stringify({ runId, cases: completedMerges }, null, 2),
      )
    }
    const refuseCompletion = async (receiver, acknowledgmentId) => {
      const before = await snapshot(receiver.target.root)
      refused(await complete(receiver, acknowledgmentId))
      assert.deepEqual(await snapshot(receiver.target.root), before)
    }
    const draftReceiver = await freshRetained('ack-preexisting-draft')
    const draftPath = join(draftReceiver.target.root, 'draft.md')
    const draftBytes = Buffer.from('draft before integration\n')
    await writeFile(draftPath, draftBytes, { mode: 0o640 })
    const draftIntegration = await request(
      'retain-preexisting-draft',
      'integrate',
      draftReceiver.target,
      { metadata: mergeMetadata },
    )
    passed(draftIntegration)
    const draftMerge = await assertRetained(draftReceiver)
    await resolutions.mixed.apply(draftReceiver.target.root)
    const draftEntries = {
      ...resolutions.mixed.entries,
      'draft.md': {
        mode: 0o100644,
        oid: await fixture.git(draftReceiver.target.root, 'hash-object', '-w', '--', draftPath),
      },
    }
    await offline(async () => {
      const answer = await request(
        'ack-preexisting-draft',
        'acknowledge-merge',
        draftReceiver.target,
        {
          mergeId: draftMerge,
          resultEntries: draftEntries,
        },
      )
      passed(answer)
      passed(
        await request('abort-preexisting-draft', 'abort-merge', draftReceiver.target, {
          mergeId: draftMerge,
        }),
      )
      assert.deepEqual(await readFile(draftPath), draftBytes)
      assert.equal((await stat(draftPath)).mode & 0o777, 0o640)
      await assertAborted(draftReceiver)
    })
    let completionCheckpoints
    for (const [name, variant] of [
      ['choices-edits-deletion-mode', 'mixed'],
      ['rename-rename-choice', 'rename'],
      ['empty-resolution', 'empty'],
    ]) {
      const receiver = await completionReceiver(name, variant)
      const { target, mergeId, history } = receiver
      await offline(async () => {
        if (variant === 'mixed') {
          await refuseCompletion(receiver, unknownConsent)
          await refuseCompletion(receiver, undefined)
          await assertRetainedGuards(receiver)
          await recordCompletion('missing-consent-refusal', receiver, { headOID: history.ours })
        }
        const acknowledgmentId = await acknowledge(receiver)
        if (variant === 'mixed') {
          await refuseCompletion(receiver, unknownConsent)
          await recordCompletion('stale-consent-refusal', receiver, { headOID: history.ours })
          const ref = join(target.root, '.git/refs/heads', history.branch)
          const original = await readFile(ref)
          await writeFile(ref, `${history.base}\n`)
          await refuseCompletion(receiver, acknowledgmentId)
          assert.equal(await fixture.git(target.root, 'rev-parse', 'HEAD'), history.base)
          await recordCompletion('changed-head-refusal', receiver, { headOID: history.base })
          await writeFile(ref, original)
          await assertRetainedGuards(receiver)
          refusedByRetainedMerge(
            await requestOrdinary('acknowledged-ordinary-tree', 'prepare-tree', target),
          )
          refusedByRetainedMerge(
            await requestOrdinary('acknowledged-ordinary-commit', 'commit', target, {
              metadata: completionMetadata,
            }),
          )
          await assertAcknowledgedIndex(receiver)
          await assertRetainedGuards(receiver)
        }
        const working = await snapshot(target.root, true)
        const answer = await complete(receiver, acknowledgmentId)
        passed(answer)
        if (variant === 'mixed') {
          completionCheckpoints = answer.nativeCheckpoints
          await simctl(
            'io',
            simulator,
            'screenshot',
            join(artifacts, 'managed-completion-status.png'),
          )
        }
        const result = await assertCompleted(receiver, answer.result.commitOID, working)
        assert.deepEqual(answer.result, result)
        if (variant === 'mixed') {
          const ordinaryTree = await requestOrdinary(
            'completed-ordinary-tree',
            'prepare-tree',
            target,
          )
          passed(ordinaryTree)
          assert.deepEqual(ordinaryTree.result, {
            treeOID: result.treeOID,
            parentOID: result.commitOID,
            branch: result.branch,
            unchanged: true,
          })
        }
        const published = await completionImage(receiver)
        await refuseCompletion(receiver, acknowledgmentId)
        passed(await request('abort-after-completion', 'abort-merge', target, { mergeId }))
        assert.deepEqual(await completionImage(receiver), published)
        await recordCompletion(name, receiver, { acknowledgmentId, result })
      })
    }
    const abortReceiver = await completionReceiver('acknowledged-safe-abort')
    await offline(async () => {
      const { target, mergeId, resolution } = abortReceiver
      const acknowledgmentId = await acknowledge(abortReceiver)
      const note = join(target.root, 'note.md')
      await writeFile(note, 'newer overlapping edit\n')
      const newer = retainedIndependent(await snapshot(target.root))
      refused(await request('abort-overlapping-resolution', 'abort-merge', target, { mergeId }))
      assert.deepEqual(retainedIndependent(await snapshot(target.root)), newer)
      await writeFile(note, resolution.bytes['note.md'])
      await writeFile(join(target.root, 'unrelated.md'), 'newer staged addition\n')
      await fixture.git(target.root, 'add', '--', 'unrelated.md')
      await writeFile(join(target.root, 'unrelated.md'), 'newer working addition\n')
      passed(await request('abort-acknowledged-resolution', 'abort-merge', target, { mergeId }))
      await assertAborted(abortReceiver, false)
      assert.equal(
        await fixture.git(target.root, 'diff', '--cached', '--name-only'),
        'unrelated.md',
      )
      assert.equal(await fixture.git(target.root, 'show', ':unrelated.md'), 'newer staged addition')
      assert.equal(
        await readFile(join(target.root, 'unrelated.md'), 'utf8'),
        'newer working addition\n',
      )
      assert.deepEqual(await readFile(join(target.root, '.env')), protectedBytes)
      await assertRetiredMerge(abortReceiver)
      await refuseCompletion(abortReceiver, acknowledgmentId)
      await recordCompletion('acknowledged-safe-abort', abortReceiver, {
        acknowledgmentId,
        headOID: abortReceiver.history.ours,
      })
    })
    const assertCompletionPending = async (target) => {
      const before = await snapshot(target.root)
      const status = await request('interrupted-completion-status', 'readonly-status', target)
      refused(status)
      assert.equal(status.refusal.code, 'recovery-needed')
      assert.deepEqual(await snapshot(target.root), before)
    }
    const completionCases = selectIOSMergeCompletionCases(completionCheckpoints)
    await writeFile(
      join(artifacts, 'managed-merge-completion-plan.json'),
      JSON.stringify({ runId, cases: completionCases }, null, 2),
    )
    for (const scenario of completionCases) {
      const receiver = await completionReceiver(scenario.name)
      const { target, mergeId, history } = receiver
      await offline(async () => {
        const acknowledgmentId = await acknowledge(receiver)
        const interrupt = async (window, action) => {
          const marker = await action(window.phase)
          const death = await killOwned(marker)
          assert.ok(death.deathObservedAt < marker.holdDeadline)
          assert.equal(marker.mergeId, mergeId)
          assert.equal(marker.acknowledgmentId, acknowledgmentId)
          const owners = await namesOrEmpty(join(target.root, '.git/holi-integration'))
          assert.deepEqual(owners, [`txn-${mergeId}`])
          const evidence = { name: `completion-${scenario.name}-${window.phase}`, marker, death }
          deaths.push(evidence)
          await writeFile(
            join(artifacts, 'managed-merge-completion-deaths.json'),
            JSON.stringify(
              {
                runId,
                deaths: deaths.filter(({ name }) => name.startsWith('completion-')),
              },
              null,
              2,
            ),
          )
          return evidence
        }
        const indexAndLogs = await completionImage(receiver)
        const initial = await interrupt(scenario.initial, (phase) =>
          complete(receiver, acknowledgmentId, { holdAt: phase }),
        )
        const interruptedHead = await fixture.git(target.root, 'rev-parse', 'HEAD')
        let cold, result
        if (!scenario.cold) {
          assert.equal(interruptedHead, history.ours)
          await assertRetainedGuards(receiver)
          assert.deepEqual(await completionImage(receiver), indexAndLogs)
          const working = await snapshot(target.root, true)
          await assertCompletionPending(target)
          const reopened = await request('recover-before-ref', 'reopen', target)
          passed(reopened)
          assert.notEqual(reopened.pid, initial.death.pid)
          if (session) assert.equal(reopened.generation, initial.marker.generation + 1)
          assert.equal(reopened.identity.nativeId, receiver.nativeId)
          const retained = await request('retryable-completion-status', 'readonly-status', target)
          passed(retained)
          assert.equal(retained.status.merge.id, mergeId)
          await assertRetainedGuards(receiver)
          assert.deepEqual(await completionImage(receiver), indexAndLogs)
          assert.deepEqual(await snapshot(target.root, true), working)
          assert.equal(await acknowledge(receiver), acknowledgmentId)
          const answer = await complete(receiver, acknowledgmentId)
          passed(answer)
          result = await assertCompleted(receiver, answer.result.commitOID, working)
          assert.deepEqual(answer.result, result)
        } else {
          assert.notEqual(interruptedHead, history.ours)
          await assertCommit(receiver, interruptedHead)
          const interruptedImage = await completionImage(receiver)
          assert.deepEqual(interruptedImage, indexAndLogs)
          await writeFile(join(target.root, 'note.md'), 'working edit after ref publication\n')
          await writeFile(join(target.root, 'newer.md'), 'untracked after ref publication\n')
          const working = await snapshot(target.root, true)
          cold = await interrupt(scenario.cold, (phase) =>
            request('interrupt-completion-recovery', 'reopen', target, {
              mergeId,
              acknowledgmentId,
              holdAt: phase,
            }),
          )
          assert.notEqual(cold.death.pid, initial.death.pid)
          if (session) assert.equal(cold.marker.generation, initial.marker.generation + 1)
          assert.equal(await fixture.git(target.root, 'rev-parse', 'HEAD'), interruptedHead)
          assert.deepEqual(await completionImage(receiver), interruptedImage)
          assert.deepEqual(await snapshot(target.root, true), working)
          await assertCompletionPending(target)
          const reopened = await request('recover-published-completion', 'reopen', target)
          passed(reopened)
          assert.notEqual(reopened.pid, cold.death.pid)
          if (session) assert.equal(reopened.generation, cold.marker.generation + 1)
          assert.equal(reopened.identity.nativeId, receiver.nativeId)
          result = await assertCompleted(receiver, interruptedHead, working)
          const published = await completionImage(receiver)
          passed(await request('reopen-recovered-completion', 'reopen', target))
          await refuseCompletion(receiver, acknowledgmentId)
          assert.deepEqual(await completionImage(receiver), published)
          assert.equal(await fixture.git(target.root, 'rev-parse', 'HEAD'), interruptedHead)
          assert.deepEqual(await snapshot(target.root, true), working)
        }
        await recordCompletion(scenario.name, receiver, {
          acknowledgmentId,
          result,
          initial,
          ...(cold ? { cold } : {}),
        })
      })
    }
    const pilot = await freshReceiver('cleanup-discovery')
    const pilotResult = await request('cleanup-discovery', 'integrate', pilot.target)
    passed(pilotResult)
    await assertImage(pilot.target, history.tip)
    await assertPreserved(pilot)
    const artifactsToInterrupt = pilotResult.nativeCheckpoints
      .filter(({ phase }) => phase === 'artifact-cleaned')
      .map(({ path }) => basename(path))
    assert.ok(artifactsToInterrupt.length > 0, 'No native artifact cleanup observations')
    assert.equal(new Set(artifactsToInterrupt).size, artifactsToInterrupt.length)
    const cases = [
      { name: 'artifact-writing', phase: 'artifact-writing', abandoned: true },
      { name: 'artifact-ready', phase: 'artifact-ready', abandoned: true },
      ...['staged', 'locked', 'files', 'metadata', 'committed', 'cleaning', 'complete'].map(
        (phase) => ({ name: phase, phase, path: '' }),
      ),
      ...['main.md', 'flip-dir/deep/old.md', 'flip-file'].map((path, index) => ({
        name: `displaced-${index}`,
        phase: 'file-old-displaced',
        path,
      })),
      ...['assets/binary.bin', 'flip-dir', 'flip-file/deep/new.md'].flatMap((path, index) => [
        { name: `consumed-${index}`, phase: 'file-new-consumed', path },
        { name: `published-${index}`, phase: 'file-new-published', path },
      ]),
      ...publicationPaths.flatMap((path, index) => [
        { name: `metadata-displaced-${index}`, phase: 'metadata-displaced', path },
        { name: `metadata-published-${index}`, phase: 'metadata-published', path },
        { name: `metadata-cleaned-${index}`, phase: 'metadata-cleaned', path },
      ]),
      ...[
        'main.md',
        'flip-dir/deep/old.md',
        'flip-file',
        'assets/binary.bin',
        'selected.md',
        'run.sh',
      ].map((path, index) => ({ name: `file-cleaned-${index}`, phase: 'file-old-cleaned', path })),
      ...lockPaths.flatMap((path, index) => [
        { name: `lock-acquired-${index}`, phase: 'lock-acquired', path },
        { name: `lock-retired-${index}`, phase: 'lock-retired', path },
        { name: `lock-cleaned-${index}`, phase: 'lock-cleaned', path },
      ]),
      ...artifactsToInterrupt.map((artifact, index) => ({
        name: `artifact-cleaned-${index}`,
        phase: 'artifact-cleaned',
        occurrence: index + 1,
        artifact,
      })),
      {
        name: 'partial-scratch',
        phase: 'file-scratch-claimed',
        path: 'assets/binary.bin',
        mutation: 'partial-scratch',
      },
      {
        name: 'replaced-scratch',
        phase: 'file-scratch-claimed',
        path: 'assets/binary.bin',
        mutation: 'replaced-scratch',
        refusal: true,
      },
      {
        name: 'unknown-file',
        phase: 'file-old-displaced',
        path: 'assets/binary.bin',
        mutation: 'unknown-file',
        refusal: true,
      },
      {
        name: 'unknown-namespace',
        phase: 'staged',
        path: '',
        mutation: 'unknown-namespace',
        refusal: true,
      },
      {
        name: 'replaced-namespace',
        phase: 'staged',
        path: '',
        mutation: 'replaced-namespace',
        refusal: true,
      },
      {
        name: 'replaced-file-parent',
        phase: 'file-new-published',
        path: 'assets/binary.bin',
        mutation: 'replaced-file-parent',
        refusal: true,
      },
      {
        name: 'replaced-lock',
        phase: 'lock-acquired',
        path: 'index.lock',
        mutation: 'replaced-lock',
        refusal: true,
      },
      ...['file-new-consumed', 'file-new-published'].flatMap((phase, phaseIndex) =>
        ['assets/binary.bin', 'flip-dir', 'flip-file/deep/new.md'].flatMap((path, pathIndex) => [
          {
            name: `newer-edit-${phaseIndex}-${pathIndex}`,
            phase,
            path,
            mutation: 'newer-edit',
            refusal: true,
          },
          {
            name: `newer-deletion-${phaseIndex}-${pathIndex}`,
            phase,
            path,
            mutation: 'newer-deletion',
            refusal: true,
          },
        ]),
      ),
      {
        name: 'identical-replacement',
        phase: 'file-new-published',
        path: 'assets/binary.bin',
        mutation: 'identical-replacement',
        refusal: true,
      },
      {
        name: 'reappeared-cleaned-lock',
        phase: 'lock-cleaned',
        path: 'index.lock',
        mutation: 'replaced-lock',
        refusal: true,
      },
      {
        name: 'reappeared-cleaned-artifact',
        phase: 'artifact-cleaned',
        mutation: 'reappeared-artifact',
        refusal: true,
      },
    ]
    const iosIntegrationCases = selectIOSIntegrationCases(cases, pilotResult.nativeCheckpoints)
    await writeFile(
      join(artifacts, 'managed-integration-plan.json'),
      JSON.stringify(
        {
          runId,
          history,
          candidateCases: cases,
          additionalNativeCoverage: 'pnpm --filter @holi/mobile test:native-host',
          iosPhysicalDeaths: iosIntegrationCases,
        },
        null,
        2,
      ),
    )
    for (const scenario of iosIntegrationCases) {
      signal?.throwIfAborted()
      const receiver = await freshReceiver(scenario.name)
      const { target } = receiver
      const marker = await request(`kill-${scenario.name}`, 'integrate', target, {
        holdAt: scenario.phase,
        ...(scenario.path === undefined ? {} : { holdPath: scenario.path }),
        holdOccurrence: scenario.occurrence ?? 1,
      })
      if (scenario.artifact) assert.equal(basename(marker.path), scenario.artifact)
      const death = await killOwned(marker)
      assert.ok(death.deathObservedAt < marker.holdDeadline)
      deaths.push({ name: scenario.name, marker, death })
      await writeFile(
        join(artifacts, 'managed-integration-deaths.json'),
        JSON.stringify({ runId, deaths }, null, 2),
      )
      const gitRoot = join(target.root, '.git')
      const transactions = join(gitRoot, 'holi-integration')
      const transactionNames = (await readdir(transactions)).filter((name) => /^txn-/.test(name))
      assert.equal(transactionNames.length, 1)
      const transaction = join(transactions, transactionNames[0])
      const binary = join(target.root, 'assets/binary.bin')
      const changedFile = join(target.root, scenario.path || 'assets/binary.bin')
      let sentinel, retained
      if (scenario.mutation === 'partial-scratch' || scenario.mutation === 'replaced-scratch') {
        const scratchNames = (await readdir(transaction)).filter((name) =>
          name.endsWith('.publish'),
        )
        assert.equal(scratchNames.length, 1)
        sentinel = join(transaction, scratchNames[0])
        if (scenario.mutation === 'replaced-scratch') {
          retained = `${sentinel}.retained`
          await rename(sentinel, retained)
        }
        await writeFile(sentinel, 'partial owned or unknown replacement bytes')
      } else if (scenario.mutation === 'unknown-file') {
        sentinel = binary
        await writeFile(sentinel, 'unknown replacement working file must stay')
      } else if (scenario.mutation === 'unknown-namespace') {
        sentinel = join(transactions, 'unknown-user-namespace')
        await mkdir(sentinel)
        await writeFile(join(sentinel, 'keep'), 'unowned namespace must stay')
      } else if (scenario.mutation === 'replaced-namespace') {
        retained = `${transactions}-retained`
        await rename(transactions, retained)
        await mkdir(transactions)
        await cp(join(retained, transactionNames[0]), transaction, { recursive: true })
        sentinel = transactions
      } else if (scenario.mutation === 'replaced-file-parent') {
        retained = join(target.root, 'assets-retained')
        await rename(join(target.root, 'assets'), retained)
        await cp(retained, join(target.root, 'assets'), { recursive: true })
        sentinel = join(target.root, 'assets')
      } else if (scenario.mutation === 'replaced-lock') {
        sentinel = join(gitRoot, 'index.lock')
        const exists = await lstat(sentinel).catch((error) => {
          if (error.code === 'ENOENT') return null
          throw error
        })
        if (exists) {
          retained = `${sentinel}.retained`
          await rename(sentinel, retained)
        }
        await writeFile(sentinel, Buffer.alloc(0))
      } else if (scenario.mutation === 'newer-edit') {
        sentinel = changedFile
        await writeFile(changedFile, 'newer user edit must stay')
      } else if (scenario.mutation === 'newer-deletion') {
        await rm(changedFile)
      } else if (scenario.mutation === 'identical-replacement') {
        sentinel = changedFile
        retained = join(gitRoot, 'acceptance-retained-file')
        const bytes = await readFile(changedFile)
        const mode = (await stat(changedFile)).mode & 0o777
        await rename(changedFile, retained)
        await writeFile(changedFile, bytes, { mode })
      } else if (scenario.mutation === 'reappeared-artifact') {
        assert.ok(marker.path.startsWith(`holi-integration/${transactionNames[0]}/`))
        sentinel = join(gitRoot, marker.path)
        await writeFile(sentinel, 'unowned recreation after unlink')
      }
      const unrelated = join(gitRoot, 'refs/heads/acceptance-unrelated')
      if (scenario.phase === 'metadata-published') {
        await writeFile(unrelated, `${history.tip}\n`)
        const updated = Buffer.from('unrelated metadata changed during interruption\n')
        await writeFile(join(gitRoot, 'info/acceptance-note'), updated)
        receiver.preserved[preservedPaths.indexOf('info/acceptance-note')] = updated
      }
      const unrelatedSnapshot = await readFile(unrelated)
      const sentinelBefore = sentinel ? await snapshot(sentinel) : undefined
      const retainedBefore = retained ? await snapshot(retained) : undefined
      const workingBefore = await snapshot(target.root, true)
      await fixture.offline()
      assert.equal(fixture.available, false)
      const trafficBefore = fixture.requests.length
      try {
        const beforeReadonly = await snapshot(target.root)
        refused(await request(`readonly-${scenario.name}`, 'readonly-status', target))
        assert.deepEqual(
          await snapshot(target.root),
          beforeReadonly,
          'Read-only status mutated pending recovery',
        )
        const recoveryAction = interruptions.length % 2 ? 'offline-storage-recovery' : 'reopen'
        const recovered = await request(`recover-${scenario.name}`, recoveryAction, target)
        if (scenario.refusal) {
          refused(recovered)
          refused(
            await request(
              `repeat-${scenario.name}`,
              recoveryAction === 'reopen' ? 'offline-storage-recovery' : 'reopen',
              target,
            ),
          )
          refused(await request(`still-pending-${scenario.name}`, 'readonly-status', target))
          assert.deepEqual(await snapshot(target.root, true), workingBefore)
          if (sentinel) assert.deepEqual(await snapshot(sentinel), sentinelBefore)
          if (retained) assert.deepEqual(await snapshot(retained), retainedBefore)
          if (scenario.mutation === 'newer-deletion')
            await assert.rejects(lstat(changedFile), { code: 'ENOENT' })
        } else {
          passed(recovered)
          if (recovered.identity) assert.equal(recovered.identity.nativeId, receiver.nativeId)
          await assertImage(target, scenario.abandoned ? history.base : history.tip)
          const reopened = await request(`verify-reopen-${scenario.name}`, 'reopen', target)
          passed(reopened)
          assert.equal(reopened.identity.nativeId, receiver.nativeId)
          const clean = await request(`verify-status-${scenario.name}`, 'readonly-status', target)
          passed(clean)
          assert.deepEqual(clean.status.changes, [])
        }
        await assertPreserved(receiver)
        assert.deepEqual(await readFile(unrelated), unrelatedSnapshot)
        assert.equal(
          fixture.requests.length,
          trafficBefore,
          'Offline recovery attempted fixture traffic',
        )
        interruptions.push({
          name: scenario.name,
          phase: marker.phase,
          path: marker.path,
          occurrence: marker.occurrence,
          action: recoveryAction,
          mutation: scenario.mutation ?? null,
          expected: scenario.refusal
            ? 'preserved-refusal'
            : scenario.abandoned
              ? 'abandoned-preparation'
              : 'integrated',
          nativeId: receiver.nativeId,
          root: target.root,
          checkpoint: marker,
          death,
          offline: true,
          readonlyBlocked: true,
        })
        await writeFile(
          join(artifacts, 'managed-integration-interruptions.json'),
          JSON.stringify({ runId, history, interruptions }, null, 2),
        )
      } finally {
        await stop()
        await fixture.online()
      }
      if (scenario.abandoned) {
        passed(await request(`retry-${scenario.name}`, 'integrate', target))
        await assertImage(target, history.tip)
      }
    }
    const reclaimProof = 'holi-integration-reclaim.json'
    const transactionPattern = /^txn-[a-f0-9-]{36}$/i
    const reclamationPhases = new Map([
      ['journal-reclaim-ready', 1],
      ['journal-proof-moved', 1],
      ['journal-proof-durable', 1],
      ['journal-leaf-unlinked', 2],
      ['journal-leaf-durable', 2],
      ['journal-directory-removed', 1],
      ['journal-directory-durable', 1],
      ['journal-proof-unlinked', 1],
      ['journal-reclaimed', 1],
    ])
    const journalState = async (target) => {
      const gitRoot = join(target.root, '.git')
      const base = join(gitRoot, 'holi-integration')
      const names = await readdir(base).catch((error) => {
        if (error.code === 'ENOENT') return []
        throw error
      })
      const transactions = names.filter((name) => transactionPattern.test(name))
      const proofPath = join(gitRoot, reclaimProof)
      const proof = await lstat(proofPath, { bigint: true }).catch((error) => {
        if (error.code === 'ENOENT') return null
        throw error
      })
      return { gitRoot, base, names, transactions, proofPath, proof }
    }
    const assertReclaimed = async (target) => {
      const state = await journalState(target)
      assert.deepEqual(state.names, [], 'Completed records remain after native reclamation')
      assert.equal(state.proof, null, 'Outside completion proof remains after reclamation')
    }
    const reclaimPilot = await freshReceiver('reclaim-discovery')
    const reclaimTraffic = fixture.requests.length
    const reclaimPilotResult = await request('reclaim-discovery', 'integrate', reclaimPilot.target)
    passed(reclaimPilotResult)
    assert.ok(fixture.requests.length > reclaimTraffic, 'Discovery did not use native transport')
    await assertImage(reclaimPilot.target, history.tip)
    await assertPreserved(reclaimPilot)
    await assertReclaimed(reclaimPilot.target)
    const occurrences = new Map()
    const reclamationWindows = reclaimPilotResult.nativeCheckpoints
      .filter(({ phase }) => reclamationPhases.has(phase))
      .map(({ phase, path }) => {
        assert.ok(
          path === reclaimProof ||
            /^holi-integration\/txn-[a-f0-9-]{36}(?:\/(?:manifest\.(?:json|tmp)|lease))?$/i.test(
              path,
            ),
          `Non-relative or unexpected reclamation checkpoint: ${phase}: ${path}`,
        )
        const occurrence = (occurrences.get(phase) ?? 0) + 1
        occurrences.set(phase, occurrence)
        return {
          name: `${phase.slice('journal-'.length)}-${occurrence}`,
          phase,
          occurrence,
          pathProfile: path.replace(/txn-[a-f0-9-]{36}/i, 'txn-UUID'),
        }
      })
    for (const [phase, count] of reclamationPhases)
      assert.equal(occurrences.get(phase), count, `Missing/duplicate native ${phase} windows`)
    for (const phase of ['journal-leaf-unlinked', 'journal-leaf-durable'])
      assert.deepEqual(
        reclamationWindows
          .filter((window) => window.phase === phase)
          .map((window) => basename(window.pathProfile)),
        ['manifest.tmp', 'lease'],
        'Both owned leaf deletion windows must be observable',
      )
    const readyWindow = reclamationWindows.find(({ phase }) => phase === 'journal-reclaim-ready')
    assert.ok(readyWindow, 'Missing the recovery-ready checkpoint for cold reclamation')
    const iosReclamationCases = selectIOSReclamationCases(reclamationWindows)
    const reclamationCases = iosReclamationCases.map((scenario) => ({ ...scenario }))
    await writeFile(
      join(artifacts, 'managed-reclamation-plan.json'),
      JSON.stringify(
        {
          runId,
          history,
          observedReclamationWindows: reclamationWindows,
          additionalNativeCoverage: 'pnpm --filter @holi/mobile test:native-host',
          iosPhysicalDeaths: reclamationCases,
        },
        null,
        2,
      ),
    )
    const interruptReclamation = async (name, action, target, window) => {
      const marker = await request(`gc-kill-${name}`, action, target, {
        holdAt: window.phase,
        holdOccurrence: window.occurrence,
      })
      assert.equal(marker.path.replace(/txn-[a-f0-9-]{36}/i, 'txn-UUID'), window.pathProfile)
      const death = await killOwned(marker)
      assert.ok(death.deathObservedAt < marker.holdDeadline)
      deaths.push({ name: `reclaim-${name}`, marker, death })
      await writeFile(
        join(artifacts, 'managed-reclamation-deaths.json'),
        JSON.stringify(
          { runId, deaths: deaths.filter(({ name }) => name.startsWith('reclaim-')) },
          null,
          2,
        ),
      )
      return { marker, death }
    }
    const completedOwner = async (target) => {
      const state = await journalState(target)
      assert.equal(state.proof, null, 'Pre-transfer finalized checkpoint changed old layout')
      assert.equal(state.transactions.length, 1)
      assert.deepEqual(state.names, state.transactions)
      const transaction = join(state.base, state.transactions[0])
      assert.deepEqual((await readdir(transaction)).sort(), [
        'lease',
        'manifest.json',
        'manifest.tmp',
      ])
      const manifestPath = join(transaction, 'manifest.json')
      const info = await lstat(manifestPath, { bigint: true })
      assert.ok(info.isFile() && info.nlink === 1n)
      const bytes = await readFile(manifestPath)
      assert.equal(JSON.parse(bytes).finalized, true)
      return { transaction, info, bytes }
    }
    const assertReclamationWindow = async (target, window, owner) => {
      const state = await journalState(target)
      const gone = [
        'journal-directory-removed',
        'journal-directory-durable',
        'journal-proof-unlinked',
        'journal-reclaimed',
      ].includes(window.phase)
      const proofGone = [
        'journal-reclaim-ready',
        'journal-proof-unlinked',
        'journal-reclaimed',
      ].includes(window.phase)
      assert.equal(state.transactions.length, gone ? 0 : 1)
      assert.deepEqual(state.names, state.transactions)
      assert.equal(state.proof === null, proofGone)
      if (window.phase === 'journal-reclaim-ready') await completedOwner(target)
      if (state.proof) {
        assert.ok(state.proof.isFile() && state.proof.nlink === 1n)
        if (owner) {
          assert.equal(state.proof.dev, owner.info.dev)
          assert.equal(
            state.proof.ino,
            owner.info.ino,
            'Proof was copied instead of exclusively moved',
          )
          assert.deepEqual(
            await readFile(state.proofPath),
            owner.bytes,
            'Proof changed format/content',
          )
        }
      }
      if (!gone && window.phase !== 'journal-reclaim-ready') {
        const leaves = (await readdir(join(state.base, state.transactions[0]))).sort()
        if (window.phase.startsWith('journal-leaf-')) {
          assert.deepEqual(leaves, window.occurrence === 1 ? ['lease'] : [])
        } else assert.deepEqual(leaves, ['lease', 'manifest.tmp'])
      }
      return !proofGone
    }
    const withoutJournal = (entries) =>
      entries.filter(
        ({ path }) =>
          path !== `.git/${reclaimProof}` &&
          path !== '.git/holi-integration' &&
          !path.startsWith('.git/holi-integration/'),
      )
    for (const scenario of reclamationCases) {
      signal?.throwIfAborted()
      const receiver = await freshReceiver(`gc-${scenario.name}`)
      const { target } = receiver
      const first = await interruptReclamation(
        scenario.reinterrupt ? `start-${scenario.name}` : scenario.name,
        'integrate',
        target,
        scenario.reinterrupt ? readyWindow : scenario,
      )
      let interruption = first
      const owner =
        first.marker.phase === 'journal-reclaim-ready' ? await completedOwner(target) : undefined
      const sentinels = []
      if (scenario.newer) {
        await fixture.git(target.root, 'config', 'user.name', 'Holi fixture')
        await fixture.git(target.root, 'config', 'user.email', 'fixture@example.invalid')
        receiver.preserved[preservedPaths.indexOf('config')] = await readFile(
          join(target.root, '.git/config'),
        )
        await writeFile(join(target.root, 'newer-commit.md'), 'newer committed user content\n')
        await fixture.git(target.root, 'add', 'newer-commit.md')
        await fixture.git(target.root, 'commit', '-m', 'newer local history after completion')
        assert.notEqual(await fixture.git(target.root, 'rev-parse', 'HEAD'), history.tip)
        await writeFile(join(target.root, 'selected.md'), 'staged newer selected bytes\n')
        await fixture.git(target.root, 'add', 'selected.md')
        await writeFile(join(target.root, 'selected.md'), 'unstaged newer selected bytes\n')
        await rm(join(target.root, 'assets/binary.bin'))
        await rm(join(target.root, 'flip-dir'))
        await fixture.git(target.root, 'add', '-u', 'flip-dir')
        const status = (await fixture.gitBytes(target.root, 'status', '--porcelain')).toString()
        assert.match(status, /^MM selected\.md$/m)
        assert.match(status, /^ D assets\/binary\.bin$/m)
        assert.match(status, /^D {2}flip-dir$/m)
      }
      if (scenario.mutation) {
        const state = await journalState(target)
        const transaction =
          state.transactions.length === 1 ? join(state.base, state.transactions[0]) : undefined
        const retain = async (path) => {
          const retained = join(documents, `gc-retained-${runId}-${ordinal}-${sentinels.length}`)
          ownedRoots.add(retained)
          metadataOnlyPaths.add(retained)
          await rename(path, retained)
          sentinels.push(retained)
          return retained
        }
        const mutation = scenario.mutation
        if (mutation === 'protected-child') {
          assert.ok(transaction)
          const path = join(transaction, 'private.local.md')
          metadataOnlyPaths.add(path)
          await writeFile(path, 'protected unknown entry must never be reclaimed\n', {
            mode: 0o600,
          })
          sentinels.push(path)
        } else if (mutation === 'proof-occupied') {
          metadataOnlyPaths.add(state.proofPath)
          await writeFile(state.proofPath, 'unowned occupied proof slot\n', { flag: 'wx' })
          sentinels.push(state.proofPath)
        } else if (mutation.startsWith('proof-') || mutation.startsWith('child-')) {
          const path = mutation.startsWith('proof-')
            ? state.proofPath
            : join(transaction, mutation === 'child-replaced' ? 'manifest.tmp' : 'lease')
          metadataOnlyPaths.add(path)
          const bytes = await readFile(path)
          if (mutation === 'proof-malformed') {
            await writeFile(path, '{malformed completion owner')
          } else {
            const retained = await retain(path)
            if (mutation.endsWith('-linked')) await link(retained, path)
            else if (mutation.endsWith('-symlink')) await symlink(retained, path)
            else await writeFile(path, bytes, { flag: 'wx', mode: 0o600 })
          }
          sentinels.push(path)
        } else {
          const path =
            mutation === 'txn-replaced'
              ? transaction
              : mutation === 'base-replaced'
                ? state.base
                : mutation === 'git-replaced'
                  ? state.gitRoot
                  : target.root
          assert.ok(path)
          metadataOnlyPaths.add(path)
          const retained = await retain(path)
          await cp(retained, path, { recursive: true })
          sentinels.push(path)
        }
      }
      const sentinelImages = await Promise.all(sentinels.map((path) => snapshot(path)))
      const beforeRecoveryState = await journalState(target)
      const outsideProofBefore =
        scenario.mutation && beforeRecoveryState.proof
          ? await snapshot(beforeRecoveryState.proofPath)
          : undefined
      const independentBefore = withoutJournal(await snapshot(target.root))
      const unrelated = join(target.root, '.git/refs/heads/acceptance-unrelated')
      const unrelatedBeforeGC = await readFile(unrelated)
      await fixture.offline()
      assert.equal(fixture.available, false)
      const trafficBefore = fixture.requests.length
      try {
        if (scenario.reinterrupt) {
          const beforeReadonly = await snapshot(target.root)
          for (let repeat = 0; repeat < 2; repeat++)
            passed(
              await request(`gc-ready-read-${repeat}-${scenario.name}`, 'readonly-status', target),
            )
          assert.deepEqual(await snapshot(target.root), beforeReadonly)
          interruption = await interruptReclamation(scenario.name, 'reopen', target, scenario)
          assert.notEqual(interruption.death.pid, first.death.pid)
        }
        const pending = scenario.mutation
          ? true
          : await assertReclamationWindow(target, scenario, owner)
        const beforeReadonly = await snapshot(target.root)
        for (let repeat = 0; repeat < 2; repeat++) {
          const result = await request(
            `gc-read-${repeat}-${scenario.name}`,
            'readonly-status',
            target,
          )
          if (pending) {
            refused(result)
            if (!['root-replaced', 'git-replaced'].includes(scenario.mutation))
              assert.equal(result.refusal?.code, 'recovery-needed')
          } else passed(result)
          assert.deepEqual(
            await snapshot(target.root),
            beforeReadonly,
            'Read-only inspection mutated reclamation evidence',
          )
        }
        const recoveryAction = reclamations.length % 2 ? 'offline-storage-recovery' : 'reopen'
        const recovered = await request(`gc-recover-${scenario.name}`, recoveryAction, target)
        if (scenario.mutation) {
          refused(recovered)
          refused(
            await request(
              `gc-repeat-${scenario.name}`,
              recoveryAction === 'reopen' ? 'offline-storage-recovery' : 'reopen',
              target,
            ),
          )
          assert.equal(
            (await journalState(target)).transactions.length,
            1,
            'Refusal lost the retained transaction namespace',
          )
          if (outsideProofBefore)
            assert.deepEqual(
              await snapshot(beforeRecoveryState.proofPath),
              outsideProofBefore,
              'Refusal lost or changed the outside proof before its transaction was removed',
            )
          const afterRecovery = await snapshot(target.root)
          refused(await request(`gc-pending-${scenario.name}`, 'readonly-status', target))
          assert.deepEqual(await snapshot(target.root), afterRecovery)
          for (let index = 0; index < sentinels.length; index++)
            assert.deepEqual(
              await snapshot(sentinels[index]),
              sentinelImages[index],
              'Reclamation modified an unowned/protected entry or its retained owner',
            )
        } else {
          passed(recovered)
          if (recovered.identity) assert.equal(recovered.identity.nativeId, receiver.nativeId)
          await assertReclaimed(target)
          const reopened = await request(`gc-verify-${scenario.name}`, 'reopen', target)
          passed(reopened)
          assert.equal(reopened.identity.nativeId, receiver.nativeId)
          await assertReclaimed(target)
          const status = await request(`gc-clean-${scenario.name}`, 'readonly-status', target)
          passed(status)
          if (!scenario.newer) {
            assert.deepEqual(status.status.changes, [])
          }
        }
        assert.deepEqual(
          withoutJournal(await snapshot(target.root)),
          independentBefore,
          'Reclamation changed independent Git or working content',
        )
        if (!scenario.mutation && !scenario.newer) await assertImage(target, history.tip)
        await assertPreserved(receiver)
        assert.deepEqual(await readFile(unrelated), unrelatedBeforeGC)
        assert.equal(fixture.requests.length, trafficBefore, 'Offline GC attempted transport')
        reclamations.push({
          name: scenario.name,
          phase: interruption.marker.phase,
          path: interruption.marker.path,
          occurrence: interruption.marker.occurrence,
          checkpoint: interruption.marker,
          death: interruption.death,
          ...(scenario.reinterrupt ? { initial: first } : {}),
          action: recoveryAction,
          mutation: scenario.mutation ?? null,
          newerHistoryAndEdits: scenario.newer ?? false,
          expected: scenario.mutation ? 'preserved-refusal' : 'reclaimed',
          nativeId: receiver.nativeId,
          root: target.root,
          offline: true,
          readonlyPending: pending,
        })
        await writeFile(
          join(artifacts, 'managed-reclamation-interruptions.json'),
          JSON.stringify({ runId, history, reclamations }, null, 2),
        )
      } finally {
        await stop()
        await fixture.online()
      }
    }
    assert.equal(await fixture.git(fixture.bare, 'rev-parse', 'refs/heads/main'), unrelatedBefore)
    assert.equal(fixture.backendFailures, 0)
    if (session) assert.equal(sessionDeaths, deaths.length)
    const noteDraftIntegration = noteDraftScenarios.complete()
    proof = {
      noteDraftIntegration,
      runId,
      cases: outcomes.length,
      coordinatorCases: coordinatorCases.length,
      cancellationCases,
      transportCancellationCases: transportCancellationScenarios.scenarios,
      coordinatorDeaths: deaths.filter(({ name }) => name.startsWith('coordinator-')).length,
      coordinatorOfflineCredentialRefusal: true,
      coordinatorPublishedActivationRecovery: true,
      coordinatorRetainedMergePreserved: true,
      integrationInterruptionCases: interruptions.length,
      reclamationCases: reclamations.length,
      retainedMergeCases: retainedMerges.length,
      retainedMergeDeaths: deaths.filter(({ name }) => name.startsWith('retained-')).length,
      mergeCompletionCases: completedMerges.length,
      mergeCompletionDeaths: completedMerges.reduce(
        (count, item) => count + Number(!!item.initial) + Number(!!item.cold),
        0,
      ),
      iosPhysicalDeaths: deaths.length,
      reclamationWindows: reclamationWindows.length,
      reclamationRecoveryInterruptions: reclamations.filter(({ initial }) => initial).length,
      reclamationRefusals: reclamations.filter(({ mutation }) => mutation).length,
      integrationArtifactsObserved: artifactsToInterrupt.length,
      integrationArtifactCheckpointDeaths: interruptions.filter(({ phase }) =>
        phase.startsWith('artifact-'),
      ).length,
      branch: target.branch,
      binaryBytes: 256,
      executableMode: '100755',
      unrelatedRefPreserved: true,
      hardlinkedReflogRefused: true,
      selectedClone: fixture.selectedHead,
      fetched: advanced,
      offlineFetchedIntegration: integratedHead,
      published: outgoing,
      collectorRequests: fixture.collectorRequests,
      ownedCleanup: false,
    }
    await writeFile(join(artifacts, 'managed-proof.json'), JSON.stringify(proof, null, 2))
  } catch (caught) {
    const finalization = beginFinalization?.() ?? {
      startedAt: Date.now(),
      deadline: Math.min(
        finalizationDeadlineLimit ?? Number.POSITIVE_INFINITY,
        Date.now() + finalizationBudgetMs,
      ),
    }
    finalizationDeadline = finalization.deadline
    const error =
      caught?.name === 'AbortError' && signal?.aborted && signal.reason ? signal.reason : caught
    primaryFailure = true
    try {
      await withinFinalizationBudget('Managed failure evidence', () =>
        preserveManagedIOSFailure({
          error,
          artifacts,
          documents,
          runId,
          active,
          outcomes,
          interruptions,
          reclamations,
          metadataOnlyPaths,
          deaths,
          roots: [...ownedRoots],
          http: {
            requests: fixture?.requests ?? [],
            backendFailures: fixture?.backendFailures ?? 0,
          },
          stop: () => stop({ finalizing: true }),
          closeFixture,
          removeRequest,
        }),
      )
    } catch (secondary) {
      console.error('Managed failure capture failed:', secondary)
    }
    throw error
  } finally {
    if (finalizationDeadline === undefined) {
      const finalization = beginFinalization?.() ?? {
        startedAt: Date.now(),
        deadline: Math.min(
          finalizationDeadlineLimit ?? Number.POSITIVE_INFINITY,
          Date.now() + finalizationBudgetMs,
        ),
      }
      finalizationDeadline = finalization.deadline
    }
    const cleanupResults = []
    for (const [name, cleanup] of [
      ['managed-app', () => stop({ finalizing: true })],
      ['git-fixture', closeFixture],
      ['request-file', removeRequest],
    ]) {
      try {
        await withinFinalizationBudget(name, cleanup)
        cleanupResults.push({ resource: name, status: 'confirmed', finishedAt: Date.now() })
      } catch (error) {
        cleanupFailures.push(error)
        cleanupResults.push({
          resource: name,
          status: 'failed',
          closure: 'unconfirmed',
          finishedAt: Date.now(),
          error: String(error),
        })
      }
    }
    try {
      await writeFile(
        join(artifacts, 'managed-cleanup.json'),
        JSON.stringify({ runId, finishedAt: Date.now(), resources: cleanupResults }, null, 2),
      )
    } catch (error) {
      cleanupFailures.push(error)
    }
    if (primaryFailure && cleanupFailures.length)
      console.error('Managed cleanup failures after primary error:', cleanupFailures)
  }
  if (cleanupFailures.length) {
    await rm(join(artifacts, 'managed-proof.json'), { force: true }).catch((error) =>
      cleanupFailures.push(error),
    )
    throw new AggregateError(cleanupFailures, 'Managed scenario cleanup failed')
  }
  return proof
}
