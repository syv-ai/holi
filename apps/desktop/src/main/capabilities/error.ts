export class CapabilityError extends Error {
  constructor(
    readonly code:
      | 'BAD_REQUEST'
      | 'FORBIDDEN'
      | 'NOT_FOUND'
      | 'CONFLICT'
      | 'UNAVAILABLE'
      | 'UNAUTHORIZED'
      | 'RATE_LIMITED',
    message: string,
    readonly next?: string,
  ) {
    super(message)
  }
}

export const NEXT_STEP: Record<CapabilityError['code'], string> = {
  BAD_REQUEST: 'fix the arguments; the usage line says what the command takes',
  FORBIDDEN: 'this is not allowed from here; do not retry, tell the person instead',
  NOT_FOUND: 'check the name or id; list what exists before asking again',
  CONFLICT: 'it changed since it was read; read it again and redo the change on what is there now',
  UNAVAILABLE: 'it needs something that is not there right now; tell the person, do not retry',
  UNAUTHORIZED:
    "the connection has to be made again; ask the person to reconnect it in Holi's vault settings",
  RATE_LIMITED: 'the service asked to be left alone; wait a minute, then make fewer calls',
}

export function trpcCodeOf(
  code: CapabilityError['code'],
):
  | 'BAD_REQUEST'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'PRECONDITION_FAILED'
  | 'UNAUTHORIZED'
  | 'TOO_MANY_REQUESTS' {
  if (code === 'UNAVAILABLE' || code === 'CONFLICT') return 'PRECONDITION_FAILED'
  if (code === 'RATE_LIMITED') return 'TOO_MANY_REQUESTS'
  return code
}

export async function unavailable<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (err) {
    if (err instanceof CapabilityError) throw err
    throw new CapabilityError('UNAVAILABLE', (err as Error).message)
  }
}
