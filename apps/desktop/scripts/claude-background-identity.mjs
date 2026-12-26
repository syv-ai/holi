const JOB_ID = /^[0-9a-f]{8}$/
const CONVERSATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

export function assertClaudeBackgroundIdentity(report) {
  const identity = report?.identity
  const job = identity?.nativeJob
  const conversationId = identity?.conversationId
  const worker = identity?.nativeWorker
  const resumed = identity?.resumed
  const observations = report?.context?.identities
  const owners = identity?.processOwners
  const workers = report?.context?.workers
  if (
    identity?.nativeConversation !== true ||
    typeof job !== 'string' ||
    !JOB_ID.test(job) ||
    identity.sessionId !== job ||
    typeof conversationId !== 'string' ||
    !CONVERSATION_ID.test(conversationId) ||
    conversationId === identity.sessionId ||
    worker?.job !== job ||
    worker?.conversationId !== conversationId ||
    resumed?.id !== job ||
    resumed.sessionId !== conversationId ||
    resumed.pid === worker.pid ||
    !Array.isArray(observations) ||
    !observations.some(
      (entry) =>
        entry?.event === 'SessionStart' &&
        entry.pid === worker.pid &&
        entry.job === job &&
        entry.sessionId === conversationId,
    ) ||
    !Array.isArray(owners) ||
    !Array.isArray(workers) ||
    ![worker.pid, resumed.pid].every(
      (pid) =>
        Number.isInteger(pid) &&
        pid >= 2 &&
        pid <= 0x7fffffff &&
        owners.some(
          (owner) =>
            owner?.pid === pid &&
            typeof owner.started === 'string' &&
            owner.started.trim() &&
            workers.some((entry) => entry?.pid === pid && entry.started === owner.started),
        ),
    )
  )
    throw new Error('Native Claude conversation or job/worker ownership proof is incomplete')
}
