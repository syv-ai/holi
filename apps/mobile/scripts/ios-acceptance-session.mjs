import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const MAX_LAUNCHES = 21
const MAX_MESSAGE_BYTES = 256 * 1024

export function createIOSAcceptanceSession({ root, launch, terminate, observeCheckpoint, maxLaunches = MAX_LAUNCHES }) {
  const runId = randomUUID()
  let sequence = 0
  let launches = 0
  let pid
  let closed = false
  let busy = false
  const requireOpen = () => {
    if (closed) throw new Error('iOS acceptance session is closed')
  }
  const paths = (seq) => ({
    request: join(root, `request-${runId}-${seq}.json`),
    response: join(root, `response-${runId}-${seq}.json`),
    credential: join(root, `credential-${runId}-${seq}.secret`),
  })
  const writeAtomic = async (target, value, mode = 0o600) => {
    const temp = `${target}.${randomUUID()}.tmp`
    await writeFile(temp, value, { mode, flag: 'wx' })
    await rename(temp, target)
  }
  const request = async (command, { caseId, credential } = {}) => {
    requireOpen()
    if (busy) throw new Error('Only one iOS acceptance request may be in flight')
    if (!pid) throw new Error('iOS acceptance process is not running')
    if (typeof command !== 'string' || !command || !/^[a-z0-9-]{1,80}$/.test(caseId ?? ''))
      throw new Error('Invalid iOS acceptance request')
    busy = true
    const seq = ++sequence
    const files = paths(seq)
    try {
      if (credential !== undefined) await writeAtomic(files.credential, credential)
      const message = { version: 1, runId, sequence: seq, caseId, expectedPid: pid, command,
        ...(credential === undefined ? {} : { credentialFile: files.credential }) }
      const payload = JSON.stringify(message)
      if (Buffer.byteLength(payload) > MAX_MESSAGE_BYTES) throw new Error('Acceptance message too large')
      await writeAtomic(files.request, payload)
      for (;;) {
        requireOpen()
        try {
          const info = await stat(files.response)
          if (info.size > MAX_MESSAGE_BYTES) throw new Error('Acceptance response too large')
          const result = JSON.parse(await readFile(files.response, 'utf8'))
          if (result.version !== 1 || result.runId !== runId || result.sequence !== seq ||
            result.caseId !== caseId || result.pid !== pid || typeof result.ok !== 'boolean')
            throw new Error('Mismatched or stale acceptance response')
          if (!result.ok) throw new Error(result.error ?? 'iOS acceptance request failed')
          return result.result
        } catch (error) {
          if (error?.code !== 'ENOENT') throw error
        }
        await delay(25)
      }
    } finally {
      await Promise.all([files.request, files.response, files.credential].map((file) => rm(file, { force: true })))
      busy = false
    }
  }
  const start = async () => {
    requireOpen()
    if (pid) throw new Error('iOS acceptance process already running')
    if (launches >= maxLaunches) throw new Error('iOS acceptance launch budget exhausted')
    launches++
    pid = await launch({ runId, generation: launches })
    if (!Number.isSafeInteger(pid) || pid < 1) { pid = undefined; throw new Error('Invalid iOS acceptance process identity') }
    return { runId, generation: launches, pid }
  }
  return {
    request,
    async interrupt(command, { caseId, observe } = {}) {
      requireOpen()
      if (!pid || busy) throw new Error('Cannot interrupt without an idle owned process')
      if (typeof observe !== 'function') throw new Error('Checkpoint observer is required')
      const active = { pid, generation: launches, runId, caseId }
      const checkpoint = await observeCheckpoint(active)
      const receipt = await observe(checkpoint)
      if (!receipt) throw new Error('Checkpoint was not proved; process remains running')
      await terminate(pid)
      pid = undefined
      return { checkpoint, receipt, interruptedPid: active.pid }
    },
    async restart() { return start() },
    async close() { closed = true; if (pid) { await terminate(pid); pid = undefined } },
    summary() { return { runId, launches, maxLaunches, pid, sequence, closed } },
    async initialize() { await mkdir(root, { recursive: true, mode: 0o700 }); return start() },
  }
}
