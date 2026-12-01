import { randomUUID } from 'node:crypto'
import { constants, mkdir, open, rename, rm, lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const MAX_LAUNCHES = 21
const MAX_MESSAGE_BYTES = 256 * 1024
const MAX_CREDENTIAL_BYTES = 16 * 1024
const CASE_ID = /^[a-z0-9][a-z0-9-]{0,79}$/
const RUN_ID = /^[a-f0-9-]{36}$/
const PHASES = new Set([
  'normal',
  'working-copy',
  'stage',
  'recovery',
  'move-stage',
  'move-recovery',
  'managed-git',
])

function validateCommand(command) {
  if (!command || typeof command !== 'object' || Array.isArray(command))
    throw new Error('Invalid iOS acceptance command')
  if (!PHASES.has(command.phase)) throw new Error('Invalid iOS acceptance command phase')
  if (command.parameters !== undefined) {
    if (
      !command.parameters ||
      typeof command.parameters !== 'object' ||
      Array.isArray(command.parameters) ||
      Object.values(command.parameters).some((value) => typeof value !== 'string')
    )
      throw new Error('Invalid iOS acceptance command parameters')
  }
  if (
    command.managedRequest !== undefined &&
    (!command.managedRequest ||
      typeof command.managedRequest !== 'object' ||
      Array.isArray(command.managedRequest))
  )
    throw new Error('Invalid managed-git request')
}

async function writeAtomic(file, value) {
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    const handle = await open(temporary, 'wx', 0o600)
    try {
      await handle.writeFile(value)
      await handle.sync()
    } finally {
      await handle.close()
    }
    await rename(temporary, file)
  } finally {
    await rm(temporary, { force: true })
  }
}

async function readOwnedFile(file, maxBytes) {
  let before
  try {
    before = await lstat(file)
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined
    throw error
  }
  if (!before.isFile() || before.isSymbolicLink() || before.size > maxBytes)
    throw new Error('Invalid or oversized iOS acceptance mailbox file')
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const after = await handle.stat()
    if (
      !after.isFile() ||
      after.dev !== before.dev ||
      after.ino !== before.ino ||
      after.size > maxBytes
    )
      throw new Error('iOS acceptance mailbox file changed while opening')
    return await handle.readFile('utf8')
  } finally {
    await handle.close()
  }
}

function responseIdentity(value, expected) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    value.version !== 1 ||
    value.runId !== expected.runId ||
    value.generation !== expected.generation ||
    value.sequence !== expected.sequence ||
    value.caseId !== expected.caseId ||
    value.pid !== expected.pid ||
    typeof value.ok !== 'boolean'
  )
    throw new Error('Mismatched or stale iOS acceptance response')
  return value
}

export function createIOSAcceptanceSession({
  root,
  runId,
  launch,
  terminate,
  signal = (pid) => {
    try {
      process.kill(pid, 0)
      return true
    } catch (error) {
      return error?.code === 'EPERM'
    }
  },
  maxLaunches = MAX_LAUNCHES,
  requestTimeoutMs = 45_000,
  readyTimeoutMs = 15_000,
} = {}) {
  if (
    typeof root !== 'string' ||
    !root ||
    !RUN_ID.test(runId ?? '') ||
    typeof launch !== 'function' ||
    typeof terminate !== 'function'
  )
    throw new Error('Invalid iOS acceptance session configuration')
  if (!Number.isInteger(maxLaunches) || maxLaunches < 1 || maxLaunches > MAX_LAUNCHES)
    throw new Error('Invalid iOS acceptance launch budget')
  let generation = 0
  let sequence = 0
  let pid
  let closed = false
  let poisoned = false
  let inFlight
  let inFlightDone
  let inFlightController
  let closePromise
  let launchAttempts = 0
  let confirmedLaunches = 0
  let verifiedDeaths = 0
  let warmRequests = 0
  let interruptedRequests = 0
  const events = []
  const files = (seq) => ({
    request: join(root, `request-${runId}-${seq}.json`),
    response: join(root, `response-${runId}-${seq}.json`),
    credential: join(root, `credential-${runId}-${seq}.secret`),
  })
  const event = (type, details = {}) => {
    if (events.length < 512) events.push({ type, ...details })
  }
  const ensureUsable = () => {
    if (closed) throw new Error('iOS acceptance session is closed')
    if (poisoned) throw new Error('iOS acceptance session is poisoned after an ambiguous failure')
  }
  const waitReady = async (launchPid, currentGeneration, signal) => {
    const readyFile = join(root, 'ready.json')
    const until = Date.now() + readyTimeoutMs
    while (Date.now() < until) {
      if (signal?.aborted) throw signal.reason ?? new Error('Operation aborted')
      const text = await readOwnedFile(readyFile, 4096)
      if (text !== undefined) {
        let ready
        try {
          ready = JSON.parse(text)
        } catch {
          throw new Error('Invalid iOS acceptance ready record')
        }
        if (
          ready.version !== 1 ||
          ready.runId !== runId ||
          ready.generation !== currentGeneration ||
          ready.pid !== launchPid
        )
          throw new Error('Mismatched iOS acceptance ready identity')
        return
      }
      if (!(await signalAlive(launchPid)))
        throw new Error('iOS acceptance process exited before ready')
      await delay(25, undefined, { signal }).catch((error) => {
        throw error
      })
    }
    throw new Error('Timed out waiting for iOS acceptance readiness')
  }
  const signalAlive = async (targetPid) => {
    try {
      return (await signal(targetPid)) !== false
    } catch {
      return false
    }
  }
  const start = async (signal) => {
    ensureUsable()
    if (pid) return
    if (launchAttempts >= maxLaunches) throw new Error('iOS acceptance launch budget exhausted')
    const thisGeneration = generation + 1
    launchAttempts++
    generation = thisGeneration
    event('launch-attempt', { generation: thisGeneration })
    try {
      await mkdir(root, { recursive: true, mode: 0o700 })
      await rm(join(root, 'ready.json'), { force: true })
      const launchedPid = await launch({ runId, generation: thisGeneration, root })
      if (!Number.isSafeInteger(launchedPid) || launchedPid < 1)
        throw new Error('Invalid iOS acceptance process identity')
      pid = launchedPid
      await waitReady(launchedPid, thisGeneration, signal)
      confirmedLaunches++
      event('launch-confirmed', { generation: thisGeneration, pid })
    } catch (error) {
      poisoned = true
      event('launch-failed', { generation: thisGeneration })
      throw error
    }
  }
  const cleanup = async (requestFiles) => {
    await Promise.all(requestFiles.map((file) => rm(file, { force: true })))
  }
  const dispatch = async (command, { caseId, credential, signal: abortSignal } = {}, observer) => {
    ensureUsable()
    if (!CASE_ID.test(caseId ?? '')) throw new Error('Invalid iOS acceptance case id')
    validateCommand(command)
    if (credential !== undefined && typeof credential !== 'string')
      throw new Error('Invalid iOS acceptance credential')
    if (credential !== undefined && Buffer.byteLength(credential) > MAX_CREDENTIAL_BYTES)
      throw new Error('iOS acceptance credential exceeds size limit')
    if (inFlight) throw new Error('Only one iOS acceptance request may be in flight')
    inFlight = true
    const controller = new AbortController()
    inFlightController = controller
    const relayAbort = () => controller.abort(abortSignal.reason)
    if (abortSignal?.aborted) relayAbort()
    else abortSignal?.addEventListener('abort', relayAbort, { once: true })
    let finish
    inFlightDone = new Promise((resolve) => {
      finish = resolve
    })
    let monitorPromise
    let observerPromise
    try {
      await start(controller.signal)
      const requestPid = pid
      const requestGeneration = generation
      const seq = ++sequence
      const path = files(seq)
      try {
        if (credential !== undefined) await writeAtomic(path.credential, credential)
        const envelope = {
          version: 1,
          runId,
          generation: requestGeneration,
          sequence: seq,
          caseId,
          expectedPid: requestPid,
          command,
          ...(credential === undefined ? {} : { credentialFile: path.credential }),
        }
        const body = JSON.stringify(envelope)
        if (Buffer.byteLength(body) > MAX_MESSAGE_BYTES)
          throw new Error('iOS acceptance request too large')
        await writeAtomic(path.request, body)
        const monitor = async () => {
          const until = Date.now() + requestTimeoutMs
          while (Date.now() < until) {
            if (controller.signal.aborted)
              throw controller.signal.reason ?? new Error('Operation aborted')
            const responseText = await readOwnedFile(path.response, MAX_MESSAGE_BYTES)
            if (responseText !== undefined) {
              let response
              try {
                response = JSON.parse(responseText)
              } catch {
                throw new Error('Invalid iOS acceptance response')
              }
              response = responseIdentity(response, {
                runId,
                generation: requestGeneration,
                sequence: seq,
                caseId,
                pid: requestPid,
              })
              await rm(path.response, { force: true })
              if (!response.ok)
                throw new Error(
                  typeof response.error === 'string'
                    ? response.error
                    : 'iOS acceptance request failed',
                )
              return response.result
            }
            if (!(await signalAlive(requestPid)))
              throw new Error('iOS acceptance process exited during request')
            await delay(25, undefined, { signal: controller.signal })
          }
          throw new Error('Timed out waiting for iOS acceptance response')
        }
        monitorPromise = monitor()
        if (!observer) {
          const result = await monitorPromise
          warmRequests++
          event('request-completed', { sequence: seq, caseId })
          return result
        }
        const active = {
          pid: requestPid,
          generation: requestGeneration,
          runId,
          caseId,
          signal: controller.signal,
        }
        observerPromise = Promise.resolve().then(() => observer(active))
        const first = await Promise.race([
          monitorPromise.then((result) => ({ kind: 'response', result })),
          observerPromise.then((checkpoint) => ({ kind: 'checkpoint', checkpoint })),
        ])
        if (first.kind === 'response')
          throw new Error('Interrupt response arrived before checkpoint observation')
        if (!first.checkpoint) throw new Error('Interrupt checkpoint was not observed')
        await terminate({ pid: requestPid, reason: 'acceptance-interrupt' })
        pid = undefined
        verifiedDeaths++
        interruptedRequests++
        event('process-interrupted', { generation: requestGeneration, pid: requestPid, caseId })
        controller.abort(new Error('Expected process interruption'))
        await Promise.allSettled([monitorPromise, observerPromise])
        return { checkpoint: first.checkpoint, interruptedPid: requestPid }
      } catch (error) {
        if (!observer || !controller.signal.aborted) {
          poisoned = true
          event(observer ? 'interrupt-failed' : 'request-failed', { sequence: seq, caseId })
        }
        throw error
      } finally {
        controller.abort(new Error('Request finished'))
        await Promise.allSettled([monitorPromise, observerPromise])
        await cleanup([path.request, path.credential])
      }
    } finally {
      abortSignal?.removeEventListener('abort', relayAbort)
      inFlightController = undefined
      inFlight = false
      finish()
    }
  }
  const session = {
    request(command, options) {
      return dispatch(command, options)
    },
    interrupt(command, { caseId, credential, observeCheckpoint, signal: abortSignal } = {}) {
      ensureUsable()
      if (typeof observeCheckpoint !== 'function')
        throw new Error('Checkpoint observer is required')
      return dispatch(command, { caseId, credential, signal: abortSignal }, observeCheckpoint)
    },
    close() {
      if (closePromise) return closePromise
      closed = true
      inFlightController?.abort(new Error('iOS acceptance session is closing'))
      closePromise = (async () => {
        if (inFlight) await inFlightDone
        if (pid) {
          const closingPid = pid
          await terminate({ pid: closingPid, reason: 'acceptance-close' })
          pid = undefined
          event('session-closed', { pid: closingPid })
        }
        await rm(join(root, 'ready.json'), { force: true })
        const { readdir } = await import('node:fs/promises')
        const names = await readdir(root).catch((error) =>
          error?.code === 'ENOENT' ? [] : Promise.reject(error),
        )
        await Promise.all(
          names
            .filter((name) => name.includes(`${runId}-`))
            .map((name) => rm(join(root, name), { force: true })),
        )
      })()
      return closePromise
    },
    summary() {
      return {
        runId,
        launchAttempts,
        confirmedLaunches,
        verifiedDeaths,
        warmRequests,
        interruptedRequests,
        sequence,
        maxLaunches,
        generation,
        pid,
        closed,
        events: events.map((item) => ({ ...item })),
      }
    },
  }
  return session
}
