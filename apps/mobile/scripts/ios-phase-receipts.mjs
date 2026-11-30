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
  let active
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

  return {
    async start(name) {
      if (!phaseNames.has(name)) throw new Error(`Unknown iOS phase: ${name}`)
      if (active) throw new Error(`iOS phase already active: ${active.name}`)
      active = { name, startedAt: now() }
      phases.push({ ...active, status: 'started' })
      await persist()
    },
    async finish({ outcome = 'completed' } = {}) {
      if (!outcomes.has(outcome)) throw new Error(`Unknown iOS phase outcome: ${outcome}`)
      if (!active) throw new Error('No iOS phase is active')
      const phase = phases.at(-1)
      phase.status = outcome
      phase.finishedAt = now()
      phase.durationMs = Math.max(0, phase.finishedAt - active.startedAt)
      active = undefined
      await persist()
    },
    async failActive(outcome = 'failed') {
      if (!active) return
      await this.finish({ outcome })
    },
  }
}
