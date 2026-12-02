import { rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const phaseNames = new Set([
  'toolchain-setup',
  'native-build',
  'simulator-boot',
  'install-fixture-setup',
  'app-verification',
  'cleanup',
])
const outcomes = new Set(['completed', 'failed', 'timed-out', 'interrupted'])

export function phaseOutcomeForError(error, interrupted = false) {
  return interrupted ? 'interrupted' : error?.timedOut === true ? 'timed-out' : 'failed'
}

export function createPhaseReceipts({ artifacts, runId, now = Date.now }) {
  const path = join(artifacts, 'phase-receipts.json')
  const temporaryPath = `${path}.tmp`
  const phases = []
  const active = new Set()
  let write = Promise.resolve()

  const persist = () => {
    const snapshot = JSON.stringify({ schemaVersion: 1, runId, phases }, null, 2)
    const operation = write.then(async () => {
      await writeFile(temporaryPath, snapshot, { mode: 0o600 })
      await rename(temporaryPath, path)
    })
    write = operation.catch(() => {})
    return operation
  }

  const begin = async (name) => {
    if (!phaseNames.has(name)) throw new Error(`Unknown iOS phase: ${name}`)
    const phase = { name, startedAt: now(), status: 'started' }
    phases.push(phase)
    active.add(phase)
    await persist()
    return phase
  }
  const finish = async (phase, outcome = 'completed') => {
    if (!outcomes.has(outcome)) throw new Error(`Unknown iOS phase outcome: ${outcome}`)
    if (!active.has(phase)) throw new Error('No matching iOS phase is active')
    phase.status = outcome
    phase.finishedAt = now()
    phase.durationMs = Math.max(0, phase.finishedAt - phase.startedAt)
    active.delete(phase)
    await persist()
  }

  return {
    async start(name) {
      await begin(name)
    },
    async finish({ outcome = 'completed' } = {}) {
      const phase = [...active].at(-1)
      if (!phase) throw new Error('No iOS phase is active')
      await finish(phase, outcome)
    },
    async failActive(outcome = 'failed') {
      const phase = [...active].at(-1)
      if (phase) await finish(phase, outcome)
    },
    async measure(name, action) {
      const phase = await begin(name)
      try {
        const result = await action()
        await finish(phase)
        return result
      } catch (error) {
        await finish(phase, phaseOutcomeForError(error))
        throw error
      }
    },
  }
}
