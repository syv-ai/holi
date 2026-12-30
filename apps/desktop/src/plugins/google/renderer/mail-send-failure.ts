import { codeOf } from './google-errors'

type SendFailureAction = 'reconnect' | 'retry' | null

export interface SendFailure {
  message: string
  action: SendFailureAction
}

const RECONNECT: SendFailure = {
  message: 'Holi needs permission to send mail. Reconnect Google in vault settings.',
  action: 'reconnect',
}

const RATE_LIMITED: SendFailure = {
  message: 'Google is rate limiting right now.',
  action: 'retry',
}

export function describeSendFailure(error: unknown): SendFailure {
  switch (codeOf(error)) {
    case 'uncertain':
      return {
        message: 'Google may have sent this message. Check Sent before trying again.',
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

  const message = error instanceof Error ? error.message : ''
  if (/permission|scope|insufficient/i.test(message)) return RECONNECT
  if (/rate limit/i.test(message)) return RATE_LIMITED
  return {
    message: message === '' ? 'That didn’t send. Your message is still here.' : message,
    action: null,
  }
}
