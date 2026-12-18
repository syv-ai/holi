type Flusher = () => Promise<void>

export type BufferOwner = { remote: string | null; path: string; tab?: string }
export type BufferScope = { remote: string | null; paths: ReadonlySet<string> }

export class BufferWriteError extends Error {
  constructor(
    readonly owner: BufferOwner,
    operation: string,
    cause: unknown,
  ) {
    const reason = cause instanceof Error ? cause.message : String(cause)
    super(`Failed to ${operation} ${owner.path}: ${reason}`, { cause })
    this.name = 'BufferWriteError'
  }
}

interface Buffer {
  flush: Flusher
  save: Flusher
  freeze?: (frozen: boolean) => void
  owner?: BufferOwner
  frozen: boolean
}

const buffers = new Set<Buffer>()
let freezeDepth = 0

export function freezeBuffers(): () => void {
  freezeDepth += 1
  if (freezeDepth === 1) setFrozen(true)
  let released = false
  return () => {
    if (released) return
    released = true
    freezeDepth -= 1
    if (freezeDepth === 0) setFrozen(false)
  }
}

function setFrozen(frozen: boolean): void {
  for (const buffer of buffers) {
    if (buffer.frozen === frozen) continue
    buffer.frozen = frozen
    buffer.freeze?.(frozen)
  }
}

export function registerBuffer(
  flush: Flusher,
  save: Flusher = flush,
  freeze?: (frozen: boolean) => void,
  owner?: BufferOwner,
): () => void {
  const entry: Buffer = { flush, save, freeze, owner, frozen: false }
  buffers.add(entry)
  if (freezeDepth > 0) {
    entry.frozen = true
    freeze?.(true)
  }
  return () => void buffers.delete(entry)
}

export async function flushAllBuffers(scope?: BufferScope): Promise<void> {
  await writeAll((b) => b.flush, 'flush', true, scope)
}

export async function saveBeforeClosing(
  close: () => void,
  rejectErrors = false,
  scope?: BufferScope,
): Promise<void> {
  await withSavedBuffers(async () => close(), rejectErrors, scope)
}

export async function withSavedBuffers<T>(
  operation: () => Promise<T>,
  rejectErrors = true,
  scope?: BufferScope,
): Promise<T | undefined> {
  const release = freezeBuffers()
  try {
    await flushAllBuffers(scope)
    return await operation()
  } catch (error) {
    console.error('[buffer] guarded operation failed:', error)
    if (rejectErrors) throw error
    return undefined
  } finally {
    release()
  }
}

/** @public */
export async function saveAllBuffers(): Promise<void> {
  await writeAll((b) => b.save, 'save')
}

export function saveBuffersOnBlur(target: Window = window): () => void {
  const onBlur = () => void saveAllBuffers()
  target.addEventListener('blur', onBlur)
  return () => target.removeEventListener('blur', onBlur)
}

async function writeAll(
  pick: (b: Buffer) => Flusher,
  what: string,
  rejectErrors = false,
  scope?: BufferScope,
): Promise<void> {
  const selected = [...buffers].filter((buffer) => {
    if (scope === undefined || buffer.owner === undefined) return true
    return (
      buffer.owner.remote === scope.remote &&
      (scope.paths.has(buffer.owner.path) ||
        (buffer.owner.tab !== undefined && scope.paths.has(buffer.owner.tab)))
    )
  })
  const results = await Promise.allSettled(
    selected.map(async (b) => {
      try {
        await pick(b)()
      } catch (error) {
        if (b.owner !== undefined) {
          throw new BufferWriteError(b.owner, what, error)
        }
        throw error
      }
    }),
  )
  const errors = results.flatMap((result) =>
    result.status === 'rejected' ? [result.reason as unknown] : [],
  )
  for (const error of errors) console.error(`[${what}] buffer failed:`, error)
  if (rejectErrors && errors.length > 0) throw errors[0]
}
