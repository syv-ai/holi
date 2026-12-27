import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

export function isNativeSessionId(value) {
  return typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value)
}

export function isNativeHookEvent(value) {
  return value === 'SessionStart' || value === 'UserPromptSubmit'
}

function processRow(pid) {
  const raw = execFileSync(
    '/bin/ps',
    ['-p', String(pid), '-o', 'pid=,ppid=,pgid=,tty=,lstart=,comm='],
    { encoding: 'utf8', timeout: 500, maxBuffer: 4096 },
  ).trim()
  const [id, parent, group, tty] = raw.split(/\s+/)
  return {
    pid: Number(id),
    parent: Number(parent),
    group: Number(group),
    tty,
    raw,
    identity: [id, group, tty, ...raw.split(/\s+/).slice(4)].join(' '),
  }
}

export function createNativeSessionOwnership({ journalPath, vault, output, exited, listing } = {}) {
  let current = null,
    generation = 0,
    revision = 0,
    retired = false,
    navigating = 0,
    physical,
    candidate
  const checkpoints = [],
    hooks = [],
    hookProcesses = new Map(),
    pending = new Set()
  const invalidate = () => {
    current = null
    candidate = undefined
    generation++
    revision++
  }
  const snapshot = () => {
    if (current) {
      try {
        if (exited() || output().length !== current.outputEpoch) current = null
        else ownedProcess()
      } catch {
        current = null
      }
    }
    return {
      currentSession: current ? { ...current } : null,
      checkpoints: checkpoints.map((checkpoint) => ({ ...checkpoint })),
    }
  }
  const ownedProcess = () => {
    const journal = JSON.parse(readFileSync(journalPath, 'utf8'))
    if (journal.drained || journal.nativeExit || exited())
      throw new Error('Owned terminal is closed')
    const native = processRow(journal.nativePid)
    if (
      native.pid !== journal.nativePid ||
      native.parent !== journal.anchorPid ||
      native.group !== journal.anchorPid ||
      !native.tty ||
      native.tty === '??' ||
      (physical && physical !== native.raw)
    )
      throw new Error('Physical terminal identity changed')
    physical ??= native.raw
    return native
  }
  return {
    capture(observation) {
      if (retired || hooks.length >= 32)
        throw new Error('Identity observation is retired or bounded')
      current = null
      revision++
      const native = JSON.parse(observation.raw)
      const owned = ownedProcess()
      const ancestry = []
      let hookProcess
      let pid = observation.hookPid
      for (let depth = 0; depth < 8 && Number.isSafeInteger(pid) && pid > 1; depth++) {
        const row = processRow(pid)
        ancestry.push(row.raw)
        hookProcess ??= row
        if (row.pid === owned.pid) break
        pid = row.parent
      }
      if (
        Number(observation.claudePid) !== owned.pid ||
        !ancestry.includes(owned.raw) ||
        native.cwd !== vault ||
        !isNativeSessionId(native.session_id) ||
        !isNativeHookEvent(native.hook_event_name)
      )
        throw new Error('Hook is not associated with the physically owned terminal')
      hookProcesses.set(observation.hookPid, hookProcess)
      const receipt = { ...observation, native, ancestry, generation, outputEpoch: output().length }
      hooks.push(receipt)
      if (native.hook_event_name === 'SessionStart') candidate = receipt
      else if (candidate?.native.session_id !== native.session_id) candidate = undefined
      return receipt
    },
    async navigate(action) {
      invalidate()
      if (retired) throw new Error('Owned terminal is retired')
      navigating++
      try {
        return await action()
      } catch (error) {
        invalidate()
        throw error
      } finally {
        navigating--
      }
    },
    observe(stage) {
      current = null
      const ticket = ++revision,
        epoch = output().length,
        observedGeneration = generation,
        hook = candidate
      const work = (async () => {
        try {
          if (retired || navigating || !hook || hook.generation !== generation) return snapshot()
          const owned = ownedProcess()
          const rows = await listing()
          if (
            retired ||
            navigating ||
            ticket !== revision ||
            observedGeneration !== generation ||
            epoch !== output().length ||
            ownedProcess().raw !== owned.raw
          )
            return snapshot()
          const matches = rows.filter(
            (row) =>
              row.kind === 'interactive' &&
              row.cwd === vault &&
              row.pid === owned.pid &&
              row.sessionId === hook.native.session_id,
          )
          if (matches.length !== 1) return snapshot()
          current = {
            sessionId: hook.native.session_id,
            processId: owned.pid,
            terminal: owned.tty,
            generation,
            outputEpoch: epoch,
            stage,
          }
          checkpoints.push({ ...current })
          return snapshot()
        } catch {
          if (ticket === revision) current = null
          return snapshot()
        }
      })()
      pending.add(work)
      void work.finally(() => pending.delete(work))
      return work
    },
    close() {
      retired = true
      invalidate()
      return snapshot()
    },
    async teardown() {
      retired = true
      invalidate()
      await Promise.allSettled([...pending])
      const deadline = Date.now() + 2500
      const drainedHooks = []
      for (const [pid, original] of hookProcesses) {
        for (;;) {
          let row
          try {
            row = processRow(pid)
          } catch (error) {
            if (error.status === 1 && !error.stdout?.length && !error.stderr?.length) break
            throw error
          }
          if (row.identity !== original.identity) break
          if (Date.now() >= deadline) throw new Error('Observed native hook did not drain')
          await new Promise((resolve) => setTimeout(resolve, 10))
        }
        drainedHooks.push({ pid, identity: original.raw, drained: true })
      }
      return { ...snapshot(), hooks: drainedHooks }
    },
    snapshot,
  }
}
