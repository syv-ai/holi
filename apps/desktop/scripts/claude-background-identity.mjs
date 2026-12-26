const JOB_ID = /^[0-9a-f]{8}$/
const CONVERSATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

export function assertClaudeBackgroundIdentity(report) {
  const identity = report?.identity
  const job = identity?.nativeJob
  const conversationId = identity?.conversationId
  const worker = identity?.nativeWorker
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
    !Number.isInteger(worker?.pid) ||
    worker.pid < 2 ||
    worker.pid > 0x7fffffff
  )
    throw new Error('Native Claude conversation or job/worker ownership proof is incomplete')
}
