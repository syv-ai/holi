import { access, chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { createOwnedProcesses } from './owned-processes.mjs'

const scriptsDir = dirname(fileURLToPath(import.meta.url))

export async function runLinuxProductionWorker({ evidence, signal, timeoutMs }) {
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
  const runtime = await mkdtemp(join(tmpdir(), 'holi-linux-acceptance-'))
  let primary
  let result
  let evidenceOwned = false
  let drained = false
  let removed = false
  try {
    await mkdir(dirname(resolve(evidence)), { recursive: true })
    await mkdir(resolve(evidence), { recursive: false })
    evidenceOwned = true
    const workerTemp = join(runtime, 'worker')
    await mkdir(workerTemp)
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
    await owned.run(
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
        'sh',
        '-c',
        'ip link set lo up && "$@"; status=$?; exit "$status"',
        'holi-worker',
        process.execPath,
        join(scriptsDir, 'run-production-app-acceptance.mjs'),
        '--evidence',
        resolve(evidence),
      ],
      {
        env: {
          ...process.env,
          HOLI_LINUX_WORKER: '1',
          HOLI_LINUX_POLICY: policy,
          HOLI_LINUX_EVIDENCE_PREPARED: '1',
          TMPDIR: workerTemp,
          DISPLAY: display.name,
          XAUTHORITY: display.auth,
        },
        signal: bounded,
        timeoutMs,
        outputLimit: 65536,
        failOnOutputLimit: true,
        label: 'contained Linux acceptance',
        stopGraceMs: 10000,
        killGraceMs: 5000,
      },
    )
    result = JSON.parse(await readFile(join(evidence, 'receipt.json'), 'utf8'))
    if (result.status !== 'passed' || !result.cleanup?.confirmed || !result.cleanup.runtimeRemoved)
      throw new Error('Linux worker did not confirm acceptance and cleanup')
  } catch (error) {
    primary = error
  } finally {
    try {
      await owned.stopAll(10000, 5000)
      if (owned.size !== 0) throw new Error('Linux worker resources remain')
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
      result.workerCleanup = {
        confirmed: drained,
        runtimeRemoved: removed,
        remainingPids: owned.remainingPids,
        ...(removed ? {} : { runtime }),
      }
      if (primary) {
        result.status = 'failed'
        result.error ??= primary.message
      }
      if (!result.cleanup)
        result.cleanup = {
          confirmed: drained,
          runtimeRemoved: removed,
          status: drained && removed ? 'passed' : 'failed',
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
