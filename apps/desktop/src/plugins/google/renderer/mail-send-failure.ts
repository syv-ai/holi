import { codeOf } from './google-errors'

type SendFailureAction = 'reconnect' | 'retry' | null

export interface SendFailure {
  message: string
  action: SendFailureAction
  uncertain?: boolean
}

const RECONNECT: SendFailure = {
  message: 'Holi needs permission to send mail. Reconnect Google in vault settings.',
  action: 'reconnect',
}

const RATE_LIMITED: SendFailure = {
  message: 'Google is rate limiting right now.',
  action: 'retry',
}

export function describeSendFailure(
  error: unknown,
  operation: 'load' | 'save' | 'send' | 'discard' = 'send',
): SendFailure {
  const message = error instanceof Error ? error.message : ''
  if (/may have (sent|saved|deleted|completed)\b/i.test(message))
    return { message, action: null, uncertain: true }
  switch (codeOf(error)) {
    case 'uncertain':
      return {
        uncertain: true,
        message:
          operation === 'send'
            ? 'Google may have sent this message. Check Sent before trying again.'
            : operation === 'save'
              ? 'Google may have saved this draft. Check Drafts before trying again.'
              : 'Google may have completed this action. Check its result before trying again.',
        action: null,
      }
    case 'FORBIDDEN':
      return RECONNECT
    case 'UNAUTHORIZED':
    case 'PRECONDITION_FAILED':
      return {
        message: 'Holi is not connected to Google. Reconnect in vault settings.',
        action: 'reconnect',
      }
    case 'TOO_MANY_REQUESTS':
      return RATE_LIMITED
  }

  if (/permission|scope|insufficient/i.test(message)) return RECONNECT
  if (/rate limit/i.test(message)) return RATE_LIMITED
  if (codeOf(error) !== null)
    return { message: message === '' ? 'That didn’t complete.' : message, action: null }
  if (operation === 'save' || operation === 'discard' || operation === 'load')
    return {
      message: message === '' ? 'That didn’t complete. Your message is still here.' : message,
      action: 'retry',
    }
  return {
    message:
      message === ''
        ? 'The send outcome may be unknown. Check Sent before trying again.'
        : `${message} The send outcome may be unknown. Check Sent before trying again.`,
    action: 'retry',
  }
}
