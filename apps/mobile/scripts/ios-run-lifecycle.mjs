import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runCommand } from './host-checks.mjs'

const defaultWorkBudgetMs = 15 * 60_000
const defaultFinalizationBudgetMs = 2 * 60_000
const terminalReserveMs = 2_000

/** Run native iOS work and its independently bounded resource finalization. */
export async function runIOSLifecycle(options, work) {
  const startedAt = Date.now()
  const workBudgetMs = options.workBudgetMs ?? defaultWorkBudgetMs
  const finalizationBudgetMs = options.finalizationBudgetMs ?? defaultFinalizationBudgetMs
  const receiptReserveMs = Math.min(terminalReserveMs, Math.max(1, finalizationBudgetMs * 0.1))
  const workDeadline = startedAt + workBudgetMs
  const callerSignal = options.signal
  const deadlineController = new AbortController()
  const workSignal = AbortSignal.any([callerSignal, deadlineController.signal].filter(Boolean))
  const deadlineReason = Object.assign(new Error('iOS workflow work deadline expired'), {
    timedOut: true,
  })
  const deadlineTimer = setTimeout(
    () => deadlineController.abort(deadlineReason),
    Math.max(0, workDeadline - Date.now()),
  )
  deadlineTimer.unref?.()
  let primaryError
  let result
  const resources = []
  const attemptedResources = new Set()
  const command = (exe, args, commandOptions = {}) => {
    const remaining = workDeadline - Date.now()
    if (remaining <= 0) {
      deadlineController.abort(deadlineReason)
      return Promise.reject(deadlineReason)
    }
    return (options.runCommand ?? runCommand)(exe, args, {
      cwd: options.cwd,
      ...commandOptions,
      timeout: Math.min(commandOptions.timeout ?? 120_000, remaining),
      signal: commandOptions.signal
        ? AbortSignal.any([workSignal, commandOptions.signal])
        : workSignal,
    })
  }
  let finalizationStartedAt
  let finalizationDeadline
  let finalizationController
  const cleanupCommand = (exe, args, commandOptions = {}) => {
    const remaining = finalizationDeadline - Date.now() - receiptReserveMs
    if (remaining <= 0) return Promise.reject(new Error('iOS finalization budget exhausted'))
    return (options.runCommand ?? runCommand)(exe, args, {
      cwd: options.cwd,
      ...commandOptions,
      timeout: Math.min(commandOptions.timeout ?? 120_000, remaining),
      signal: finalizationController.signal,
    })
  }
  try {
    result = await work({
      command,
      signal: workSignal,
      addResource(resource, cleanup) {
        resources.push({ resource, cleanup, status: 'pending' })
      },
    })
  } catch (error) {
    const isAbort = error?.name === 'AbortError'
    primaryError =
      isAbort && workSignal.aborted
        ? workSignal.reason
        : error === callerSignal?.reason
          ? (callerSignal.reason ?? error)
          : error
  } finally {
    clearTimeout(deadlineTimer)
  }

  finalizationStartedAt = options.finalizationStartedAt ?? Date.now()
  finalizationDeadline = Math.min(
    startedAt + workBudgetMs + finalizationBudgetMs,
    finalizationStartedAt + finalizationBudgetMs,
  )
  finalizationController = new AbortController()
  const finalizationTimer = setTimeout(
    () => finalizationController.abort(new Error('iOS finalization deadline expired')),
    Math.max(0, finalizationDeadline - Date.now()),
  )
  finalizationTimer.unref?.()
  const remainingForCleanup = () =>
    Math.max(0, finalizationDeadline - Date.now() - receiptReserveMs)
  const cleanup = async (resource, action) => {
    const entry = resources.find((item) => item.resource === resource) ?? {
      resource,
      status: 'pending',
    }
    attemptedResources.add(resource)
    if (!resources.includes(entry)) resources.push(entry)
    const budget = remainingForCleanup()
    if (budget <= 0) {
      entry.status = 'unconfirmed'
      entry.error = 'finalization budget exhausted before cleanup started'
      return false
    }
    let timer
    try {
      await Promise.race([
        action({
          signal: finalizationController.signal,
          deadline: finalizationDeadline,
          command: cleanupCommand,
        }),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error(`${resource} cleanup exceeded finalization budget`))
          }, budget)
        }),
      ])
      entry.status = 'confirmed'
      entry.finishedAt = Date.now()
      return true
    } catch (error) {
      entry.status =
        Date.now() >= finalizationDeadline - receiptReserveMs ? 'unconfirmed' : 'failed'
      entry.error = String(error)
      entry.finishedAt = Date.now()
      return false
    } finally {
      clearTimeout(timer)
    }
  }
  const diagnostics = async (action) => {
    const budget = remainingForCleanup()
    if (budget <= 0) return false
    let timer
    try {
      await Promise.race([
        action({ signal: finalizationController.signal, deadline: finalizationDeadline }),
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('diagnostics exceeded finalization budget')),
            budget,
          )
        }),
      ])
      return true
    } catch {
      return false
    } finally {
      clearTimeout(timer)
    }
  }
  for (const entry of resources) {
    if (entry.status !== 'pending') continue
    if (!attemptedResources.has(entry.resource) && entry.cleanup)
      await cleanup(entry.resource, entry.cleanup)
    else entry.status = 'unconfirmed'
  }
  if (options.finalize) {
    const budget = remainingForCleanup()
    if (budget <= 0) {
      resources.push({
        resource: 'finalization',
        status: 'unconfirmed',
        error: 'finalization budget exhausted',
      })
    } else {
      let timer
      try {
        await Promise.race([
          options.finalize({
            cleanup,
            diagnostics,
            resources,
            signal: finalizationController.signal,
            deadline: finalizationDeadline,
            command: cleanupCommand,
            remaining: remainingForCleanup,
          }),
          new Promise((_, reject) => {
            timer = setTimeout(
              () => reject(new Error('finalization callback exceeded budget')),
              budget,
            )
          }),
        ])
      } catch (error) {
        resources.push({
          resource: 'finalization',
          status: Date.now() >= finalizationDeadline - receiptReserveMs ? 'unconfirmed' : 'failed',
          error: String(error),
        })
      } finally {
        clearTimeout(timer)
      }
    }
  }
  const cleanupOutcome = resources.every(({ status }) => status === 'confirmed')
    ? 'completed'
    : 'incomplete'
  if ((primaryError || cleanupOutcome !== 'completed') && options.artifacts) {
    const budget = remainingForCleanup()
    if (budget > 0) {
      let timer
      try {
        await Promise.race([
          Promise.all(
            ['acceptance.json', 'managed-proof.json'].map((name) =>
              rm(join(options.artifacts ?? '', name), { force: true }),
            ),
          ),
          new Promise((_, reject) => {
            timer = setTimeout(
              () => reject(new Error('success artifact cleanup timed out')),
              budget,
            )
          }),
        ])
      } catch {
        // The terminal receipt remains the authoritative outcome.
      } finally {
        clearTimeout(timer)
      }
    }
  }
  const finishedAt = Date.now()
  const primaryOutcome = primaryError
    ? primaryError.timedOut
      ? 'timed-out'
      : callerSignal?.aborted || primaryError.interrupted
        ? 'interrupted'
        : 'failed'
    : 'completed'
  const receipt = {
    runId: options.runId,
    startedAt,
    finishedAt,
    primaryOutcome,
    ...(primaryError ? { primaryError: String(primaryError) } : {}),
    workBudgetMs,
    finalizationBudgetMs,
    workDeadline,
    finalizationStartedAt,
    finalizationDeadline,
    cleanupOutcome,
    resources: resources.map((entry) =>
      Object.fromEntries(Object.entries(entry).filter(([key]) => key !== 'cleanup')),
    ),
  }
  try {
    const persist = options.writeReceipt
      ? options.writeReceipt(receipt)
      : options.artifacts
        ? writeFile(
            join(options.artifacts, 'whole-run-cleanup.json'),
            JSON.stringify(receipt, null, 2),
          )
        : Promise.resolve()
    const receiptBudget = Math.max(0, finalizationDeadline - Date.now())
    if (!receiptBudget)
      throw new Error('iOS finalization budget exhausted before receipt persistence')
    let timer
    try {
      await Promise.race([
        persist,
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('whole-run receipt persistence exceeded finalization budget')),
            receiptBudget,
          )
        }),
      ])
    } finally {
      clearTimeout(timer)
    }
  } catch (error) {
    primaryError ??= error
  }
  clearTimeout(finalizationTimer)
  if (primaryError) throw primaryError
  if (receipt.cleanupOutcome !== 'completed')
    throw new Error('iOS resource cleanup was not confirmed')
  return result
}
