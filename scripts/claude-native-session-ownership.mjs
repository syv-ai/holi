export function createNativeSessionOwnership() {
  let current = null
  const checkpoints = []

  const snapshot = () => ({
    currentSession: current,
    checkpoints: checkpoints.map((checkpoint) => ({ ...checkpoint })),
  })

  return {
    observe({ sessionId, listedSessionId, jobId, processId, displayed }) {
      if (
        displayed !== true ||
        typeof sessionId !== 'string' ||
        sessionId.length === 0 ||
        sessionId !== listedSessionId ||
        typeof jobId !== 'string' ||
        !/^[0-9a-f]{8}$/.test(jobId) ||
        !Number.isSafeInteger(processId) ||
        processId <= 0
      ) {
        current = null
        return snapshot()
      }
      current = { sessionId, jobId, processId }
      if (!checkpoints.some((checkpoint) => checkpoint.sessionId === sessionId))
        checkpoints.push({ ...current })
      return snapshot()
    },
    navigationFailed() {
      current = null
      return snapshot()
    },
    close(sessionId) {
      if (current?.sessionId === sessionId) current = null
      return snapshot()
    },
    teardown() {
      current = null
      return snapshot()
    },
    snapshot,
  }
}
