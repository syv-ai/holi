import {
  access,
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { createOwnedProcesses } from './owned-processes.mjs'
import { stageProductionCodex } from './production-app-codex.mjs'
import { stageProductionPi } from './production-app-pi.mjs'
import { listNativeProcesses, listPidNamespace } from './production-native-processes.mjs'
import { startOwnedLinuxDesktop } from './production-app-linux-desktop.mjs'

const scriptsDir = dirname(fileURLToPath(import.meta.url))

export async function runLinuxProductionWorker({
  evidence,
  signal,
  timeoutMs,
  scenario = 'notes',
  cancelWhenNativeReady = false,
}) {
  const deadline = AbortSignal.timeout(timeoutMs)
  const bounded = signal ? AbortSignal.any([signal, deadline]) : deadline
  bounded.throwIfAborted()
  await access(resolve(evidence)).then(
    () => {
      throw new Error('evidence directory already exists')
    },
    (error) => {
      if (error.code !== 'ENOENT') throw error
    },
  )
  const owned = createOwnedProcesses({ signal: bounded })
  const runtime = await mkdtemp(join(await realpath(tmpdir()), 'pa-'))
  const workerOwned = createOwnedProcesses()
  const workerTemp = join(runtime, 'w')
  let codexInstall
  let piInstall
  let workerStarted = false
  let nativeBackstop
  let namespaceBackstop
  let primary
  let result
  let evidenceOwned = false
  let desktopProbe
  let drained = false
  let removed = false
  try {
    await mkdir(dirname(resolve(evidence)), { recursive: true })
    await mkdir(resolve(evidence), { recursive: false })
    evidenceOwned = true
    if (scenario === 'pi-inbox') {
      piInstall = await stageProductionPi({
        root: runtime,
        run: (command, args, options) => owned.run(command, args, options),
        signal: bounded,
      })
    } else if (['codex-inbox', 'codex-banner'].includes(scenario)) {
      codexInstall = await stageProductionCodex({
        root: runtime,
        run: (command, args, options) => owned.run(command, args, options),
        signal: bounded,
      })
    }
    await mkdir(workerTemp, { mode: 0o700 })
    const home = join(runtime, 'home')
    await mkdir(home, { mode: 0o700 })
    const policy = join(runtime, 'linux-policy')
    await owned.run(
      'cc',
      [
        '-O2',
        '-Wall',
        '-Wextra',
        '-Werror',
        join(scriptsDir, 'production-app-linux-policy.c'),
        '-o',
        policy,
      ],
      { signal: bounded, timeoutMs: 30000 },
    )
    await chmod(policy, 0o700)
    const display = await startDisplay(runtime, owned, bounded)
    bounded.throwIfAborted()
    if (scenario === 'desktop-bootstrap') {
      desktopProbe = await startOwnedLinuxDesktop({
        owned,
        signal: bounded,
        display: display.name,
        auth: display.auth,
        runtime,
        evidence: resolve(evidence),
        environment: {
          PATH: process.env.PATH,
          ...(process.env.LD_LIBRARY_PATH ? { LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH } : {}),
          ...(process.env.XDG_DATA_DIRS ? { XDG_DATA_DIRS: process.env.XDG_DATA_DIRS } : {}),
          ...(process.env.XDG_CONFIG_DIRS ? { XDG_CONFIG_DIRS: process.env.XDG_CONFIG_DIRS } : {}),
          HOME: home,
          USERPROFILE: home,
          LANG: 'C.UTF-8',
          TMPDIR: workerTemp,
        },
      })
      await desktopProbe.close()
      result = { schema: 1, scenario, status: 'passed', desktop: { ready: desktopProbe.ready } }
    } else {
      const emergency = new AbortController()
      let timer
      let forward
      const abort = () => {
        forward = writeFile(join(workerTemp, 'cancel'), '', { mode: 0o600, flag: 'wx' }).catch(
          (error) => emergency.abort(error),
        )
        timer = setTimeout(
          () => emergency.abort(new Error('worker cancellation grace expired')),
          55_000,
        )
      }
      bounded.addEventListener('abort', abort, { once: true })
      workerStarted = true
      try {
        await workerOwned.run(
          'unshare',
          [
            '--user',
            '--map-current-user',
            '--net',
            '--pid',
            '--fork',
            '--kill-child=KILL',
            '--mount-proc',
            '--keep-caps',
            '/bin/bash',
            '-c',
            'ip link set lo up && { "$@" & child=$!; wait "$child"; }; exit "$?"',
            'holi-worker',
            process.execPath,
            join(scriptsDir, 'run-production-app-acceptance.mjs'),
            '--evidence',
            resolve(evidence),
            ...(['codex-inbox', 'pi-inbox', 'codex-banner'].includes(scenario)
              ? ['--scenario', scenario]
              : []),
            ...(cancelWhenNativeReady ? ['--cancel-when-native-ready'] : []),
          ],
          {
            env: {
              PATH: process.env.PATH,
              ...(process.env.LD_LIBRARY_PATH
                ? { LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH }
                : {}),
              ...(process.env.XDG_DATA_DIRS ? { XDG_DATA_DIRS: process.env.XDG_DATA_DIRS } : {}),
              ...(process.env.XDG_CONFIG_DIRS
                ? { XDG_CONFIG_DIRS: process.env.XDG_CONFIG_DIRS }
                : {}),
              HOME: home,
              USERPROFILE: home,
              LANG: 'C.UTF-8',
              HOLI_LINUX_WORKER: '1',
              HOLI_LINUX_POLICY: policy,
              HOLI_LINUX_EVIDENCE_PREPARED: '1',
              ...(codexInstall ? { HOLI_CODEX_INSTALL: codexInstall.installation } : {}),
              ...(piInstall ? { HOLI_PI_INSTALL: join(runtime, 'pi-install') } : {}),
              TMPDIR: workerTemp,
              DISPLAY: display.name,
              XAUTHORITY: display.auth,
            },
            signal: emergency.signal,
            timeoutMs: timeoutMs + 55_000,
            outputLimit: 65536,
            failOnOutputLimit: true,
            label: 'contained Linux acceptance',
            stopGraceMs: 10000,
            killGraceMs: 5000,
          },
        )
      } finally {
        bounded.removeEventListener('abort', abort)
        clearTimeout(timer)
        await forward
      }
    }
    bounded.throwIfAborted()
    if (scenario !== 'desktop-bootstrap')
      result = JSON.parse(await readFile(join(evidence, 'receipt.json'), 'utf8'))
    if (
      scenario !== 'desktop-bootstrap' &&
      (result.status !== 'passed' ||
        !result.cleanup?.confirmed ||
        !result.cleanup.runtimeRemovalDeferred ||
        (codexInstall && !result.cleanup.codexTransportClosed) ||
        (piInstall && !result.cleanup.piTransportClosed))
    )
      throw new Error('Linux worker did not confirm acceptance and deferred runtime cleanup')
    if (cancelWhenNativeReady && (!result.cancellation || !result.interaction?.cleanup?.confirmed))
      throw new Error('Linux worker did not confirm live native cancellation and PTY drainage')
  } catch (error) {
    primary = error
  } finally {
    try {
      const stops = await Promise.allSettled([
        workerOwned.stopAll(10000, 5000),
        owned.stopAll(10000, 5000),
      ])
      const failures = stops
        .filter(({ status }) => status === 'rejected')
        .map(({ reason }) => reason)
      if (failures.length) throw new AggregateError(failures, 'Linux worker cleanup failed')
      if (owned.size !== 0 || workerOwned.size !== 0)
        throw new Error('Linux worker resources remain')
      const namespace = await readFile(join(workerTemp, 'pid-namespace'), 'utf8').catch((error) => {
        if (error.code === 'ENOENT') return null
        throw error
      })
      if (!namespace && (codexInstall || piInstall) && workerStarted)
        throw new Error('Cannot confirm Codex worker drainage without its PID namespace identity')
      if (namespace) {
        if (!/^pid:\[\d+\]$/.test(namespace) || namespace === (await readlink('/proc/self/ns/pid')))
          throw new Error('Worker PID namespace was not distinct from its parent')
        const remaining = await listPidNamespace(namespace)
        namespaceBackstop = { namespace, remaining }
        if (remaining.length) throw new Error('Owned PID namespace still has residents')
      }
      if ((codexInstall || piInstall) && workerStarted) {
        const executable = piInstall ? process.execPath : codexInstall.provenance.executable
        const native = piInstall
          ? await listNativeProcesses({ executable, script: piInstall.provenance.executable })
          : await listNativeProcesses({ executable })
        nativeBackstop = { executable, remaining: native }
        if (native.length) throw new Error('Pinned native agent survived the owned PID namespace')
      }
      drained = true
      await rm(runtime, { recursive: true, force: false })
      await access(runtime).then(
        () => {
          throw new Error('Linux worker runtime remains')
        },
        (error) => {
          if (error.code !== 'ENOENT') throw error
        },
      )
      removed = true
    } catch (error) {
      if (primary)
        primary = new AggregateError([primary, error], 'Linux acceptance and cleanup failed')
      else primary = error
    }
  }
  if (evidenceOwned) {
    const receiptPath = join(evidence, 'receipt.json')
    try {
      result ??= await readFile(receiptPath, 'utf8').then(JSON.parse, (error) => {
        if (error.code !== 'ENOENT') throw error
        return { schema: 1, status: 'failed' }
      })
      const orderlyTransport =
        result.cleanup?.codexTransportClosed ?? result.cleanup?.piTransportClosed
      const codexDrainage =
        (codexInstall || piInstall) &&
        workerStarted &&
        (orderlyTransport !== undefined || !result.cleanup)
          ? !drained
            ? 'unconfirmed'
            : orderlyTransport
              ? 'orderly'
              : 'forced-namespace'
          : undefined
      result.workerCleanup = {
        confirmed: drained,
        ...(codexDrainage
          ? {
              codexDrainage: codexInstall ? codexDrainage : undefined,
              piDrainage: piInstall ? codexDrainage : undefined,
            }
          : {}),
        runtimeRemoved: removed,
        remainingPids: [...owned.remainingPids, ...workerOwned.remainingPids],
        ...(nativeBackstop ? { nativeBackstop } : {}),
        ...(namespaceBackstop ? { namespaceBackstop } : {}),
        ...(removed ? {} : { runtime }),
      }
      if (primary) {
        result.status = 'failed'
        result.error ??= primary.message
      }
      if (result.cleanup?.runtimeRemovalDeferred) result.cleanup.runtimeRemoved = removed
      if (!result.cleanup)
        result.cleanup = {
          confirmed: !workerStarted && drained,
          runtimeRemoved: removed,
          status: workerStarted ? 'no-worker-receipt' : drained && removed ? 'passed' : 'failed',
        }
      await writeFile(receiptPath, JSON.stringify(result, null, 2) + '\n')
    } catch (error) {
      primary = primary
        ? new AggregateError([primary, error], 'Linux acceptance receipt failed')
        : error
    }
  }
  if (primary) throw primary
  return result
}

async function startDisplay(runtime, owned, signal) {
  const auth = join(runtime, 'Xauthority')
  const cookie = randomBytes(16).toString('hex')
  await writeFile(auth, '', { mode: 0o600, flag: 'wx' })
  await owned.run('xauth', ['-f', auth, 'add', ':0', 'MIT-MAGIC-COOKIE-1', cookie], {
    signal,
    label: 'prepare display authentication',
  })
  const server = owned.start(
    'Xvfb',
    ['-displayfd', '1', '-screen', '0', '1280x900x24', '-nolisten', 'tcp', '-auth', auth],
    { outputLimit: 4096 },
  )
  let display = ''
  server.child.stdout.on('data', (chunk) => {
    display = (display + chunk.toString()).slice(-128)
  })
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(10000)])
  for (;;) {
    bounded.throwIfAborted()
    if (server.child.exitCode !== null || server.child.signalCode !== null)
      throw new Error('owned Xvfb exited before readiness: ' + server.output)
    if (/^\d+\n$/.test(display)) break
    await sleep(25, undefined, { signal: bounded })
  }
  const name = ':' + Number(display.trim())
  await owned.run('xauth', ['-f', auth, 'add', name, 'MIT-MAGIC-COOKIE-1', cookie], {
    signal,
    label: 'bind display authentication',
  })
  return { name, auth }
}
