export type TerminalKeyAction =
  | { kind: 'write'; seq: string }
  | { kind: 'scroll'; to: 'top' | 'bottom' }
  | { kind: 'copy' }
  | { kind: 'paste' }
  | null

export type KeyChord = Pick<
  KeyboardEvent,
  'type' | 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'
>

export function terminalKeyAction(
  e: KeyChord,
  hasSelection: boolean,
  provider?: 'pi' | 'claude' | 'codex',
): TerminalKeyAction {
  if (e.type !== 'keydown') return null
  const mod = e.metaKey || e.ctrlKey

  if (e.key === 'Enter' && e.shiftKey && !mod)
    return { kind: 'write', seq: provider === 'pi' ? '\x1b[13;2u' : '\x1b\r' }

  if (provider === 'pi' && e.altKey && !mod && !e.shiftKey) {
    if (e.key === 'ArrowUp') return { kind: 'write', seq: '\x1b[5~' }
    if (e.key === 'ArrowDown') return { kind: 'write', seq: '\x1b[6~' }
  }

  if (e.altKey && !mod) {
    if (e.key === 'ArrowLeft') return { kind: 'write', seq: '\x1bb' }
    if (e.key === 'ArrowRight') return { kind: 'write', seq: '\x1bf' }
    if (e.key === 'Backspace') return { kind: 'write', seq: '\x1b\x7f' }
  }

  if (!mod) return null

  if (e.metaKey && !e.ctrlKey) {
    if (e.key === 'ArrowLeft') return { kind: 'write', seq: '\x1b[H' }
    if (e.key === 'ArrowRight') return { kind: 'write', seq: '\x1b[F' }
    if (e.key === 'Backspace') return { kind: 'write', seq: '\x15' }
    if (e.key === 'ArrowUp') return { kind: 'scroll', to: 'top' }
    if (e.key === 'ArrowDown') return { kind: 'scroll', to: 'bottom' }
  }

  if (e.code === 'KeyC' && hasSelection) return { kind: 'copy' }
  if (e.code === 'KeyV') return { kind: 'paste' }
  return null
}
