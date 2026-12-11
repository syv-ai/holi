const NOT_CONNECTED = /not connected|connect Google|no longer valid|not configured/i
const NEEDS_SCOPE = 'Holi needs new Google permissions for this. Reconnect Google in settings.'
const NOT_CONNECTED_MESSAGE = 'Google isn’t connected. Connect it in vault settings.'
const RATE_LIMITED = 'Google is rate limiting. Try again in a moment.'

export function codeOf(err: unknown): string | null {
  const data = (err as { data?: { code?: unknown } } | null)?.data
  return typeof data?.code === 'string' ? data.code : null
}

export function messageOf(err: unknown, fallback: string): string {
  return err instanceof Error && err.message !== '' ? err.message : fallback
}

export function attachmentConsentNeeded(err: unknown): boolean {
  const code = codeOf(err)
  return (
    code === 'UNAUTHORIZED' ||
    (code === 'FORBIDDEN' &&
      /^(this Google permission was not granted|Reconnect Google to grant\b)/i.test(
        messageOf(err, ''),
      ))
  )
}

export function isDisconnected(err: unknown): boolean {
  const code = codeOf(err)
  const message = err instanceof Error ? err.message : ''
  return code === 'UNAUTHORIZED' || code === 'PRECONDITION_FAILED' || NOT_CONNECTED.test(message)
}

export function explainWriteFailure(err: unknown): string {
  switch (codeOf(err)) {
    case 'FORBIDDEN':
      return NEEDS_SCOPE
    case 'UNAUTHORIZED':
    case 'PRECONDITION_FAILED':
      return NOT_CONNECTED_MESSAGE
    case 'TOO_MANY_REQUESTS':
    case 'RATE_LIMITED':
      return RATE_LIMITED
  }
  const message = err instanceof Error ? err.message : ''
  if (/permission|scope|insufficient/i.test(message)) return NEEDS_SCOPE
  if (NOT_CONNECTED.test(message)) return NOT_CONNECTED_MESSAGE
  if (/rate limit/i.test(message)) return RATE_LIMITED
  return message === '' ? 'That didn’t stick. Try again.' : message
}
