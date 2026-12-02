/**
 * Every editor buffer that might have unsaved text in it.
 *
 * Main commits only what is on disk, so the flush covers every open buffer, not
 * whichever pane is mounted. It answers with no buffers too (the sign-in screen).
 */

type Flusher = () => Promise<void>

export type BufferOwner = { remote: string; path: string }
export type BufferScope = { remote: string | null; paths: ReadonlySet<string> }

/** A flush failure tied to the buffer that could not be preserved. */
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

/** The two ways a buffer can be asked to write itself. */
interface Buffer {
  /** Unconditional (quit, vault switch, a rename, move or delete): losing
   *  keystrokes is worse than briefly invalid syntax; failures reject flush. */
  flush: Flusher
  /** Gated (⌘S, window blur): holds off while syntax is broken, so a half-typed `tags: [`
   *  is never the saved state. */
  save: Flusher
  freeze?: (frozen: boolean) => void
  owner?: BufferOwner
  frozen: boolean
}

const buffers = new Set<Buffer>()
let freezeDepth = 0

/** Synchronously freeze mounted and subsequently-mounted editors until released. */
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

/** Register a buffer's writers. Returns the deregistration. */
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

/**
 * Write every dirty buffer.
 *
 * Waits for every buffer and rejects if any write fails, so a caller can stop
 * a destructive lifecycle operation rather than discard dirty text.
 */
export async function flushAllBuffers(scope?: BufferScope): Promise<void> {
  await writeAll((b) => b.flush, 'flush', true, scope)
}

/** Keep editors mounted and stable until closing can preserve their text. */
export async function saveBeforeClosing(
  close: () => void,
  rejectErrors = false,
  scope?: BufferScope,
): Promise<void> {
  await withSavedBuffers(async () => close(), rejectErrors, scope)
}

/** Persist every editor before an asynchronous operation can invalidate its context.
 *  Editors stay frozen until the complete operation settles, then always thaw. */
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

/**
 * Write every buffer willing to be written, for ⌘S: every pane's work, not
 * just the focused one.
 */
/** @public Used by buffer-registry tests to exercise the save policy directly. */
export async function saveAllBuffers(): Promise<void> {
  await writeAll((b) => b.save, 'save')
}

/**
 * Leaving the window saves every buffer, gated: nothing is lost by waiting,
 * and a half-typed settings file written on the way out would be read back
 * as empty. Returns the unsubscribe.
 */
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
    return buffer.owner.remote === scope.remote && scope.paths.has(buffer.owner.path)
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
