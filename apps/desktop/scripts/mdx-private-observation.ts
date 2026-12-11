export type MdxFailureCategory =
  | 'graph-timeout'
  | 'cancelled/superseded'
  | 'context/lease/ownerunavailable'
  | 'knowncompilerfailure'
  | 'unknown'

type ErrorLike = { message?: unknown; cause?: unknown }

const readProperty = (value: unknown, key: 'message' | 'cause'): unknown => {
  if ((typeof value !== 'object' || value === null) && typeof value !== 'function') return undefined
  try {
    return (value as ErrorLike)[key]
  } catch {
    return undefined
  }
}

const classifyText = (message: unknown): MdxFailureCategory | undefined => {
  if (typeof message !== 'string') return undefined
  if (message === 'MDX dependency inspection timed out') return 'graph-timeout'
  if (/cancel|supersed/i.test(message)) return 'cancelled/superseded'
  if (/context|lease|owner unavailable/i.test(message)) return 'context/lease/ownerunavailable'
  if (message === 'MDX compilation failed' || message === 'MDX dependency inspection failed')
    return 'knowncompilerfailure'
  return undefined
}

export const classifyMdxFailure = (error: unknown, signal?: AbortSignal): MdxFailureCategory => {
  const signalClassification = signal?.aborted
    ? classifyText(
        typeof signal.reason === 'string' ? signal.reason : readProperty(signal.reason, 'message'),
      )
    : undefined
  if (signalClassification === 'graph-timeout') return signalClassification
  const visited = new Set<unknown>()
  let candidate = error
  let classification: MdxFailureCategory | undefined
  for (let depth = 0; depth < 8 && candidate !== undefined; depth += 1) {
    if (visited.has(candidate)) break
    visited.add(candidate)
    const current = classifyText(readProperty(candidate, 'message'))
    if (current === 'graph-timeout') return current
    if (current) classification = current
    const next = readProperty(candidate, 'cause')
    if (next === undefined) break
    candidate = next
  }
  return signalClassification ?? classification ?? 'unknown'
}

export const observeMdxFailure = (
  observer: (event: Record<string, string | number | boolean | null>) => void,
  buildEvent: () => Record<string, string | number | boolean | null> | null,
): void => {
  try {
    const event = buildEvent()
    if (event) observer(event)
  } catch {}
}
