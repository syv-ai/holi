const AGENT = 'agent'

export interface SessionTerminalHandle {
  focus(): void
  write(data: Uint8Array | string): void
}

const terminals = new Map<string, SessionTerminalHandle>()

export function registerSessionTerminal(id: string, handle: SessionTerminalHandle): () => void {
  terminals.set(id, handle)
  return () => {
    if (terminals.get(id) === handle) terminals.delete(id)
  }
}

export function focusSessionTerminal(id: string): boolean {
  const handle = terminals.get(id)
  if (handle === undefined) return false
  handle.focus()
  return true
}

export function receivePtyData(payload: unknown): void {
  const p = payload as { id?: unknown; data?: unknown }
  if (typeof p?.id !== 'string') return
  if (typeof p.data !== 'string' && !(p.data instanceof Uint8Array)) return
  terminals.get(p.id)?.write(p.data)
}

export function typeIntoTerminal(remote: string, id: string, data: string): void {
  window.holi.plugin.send(AGENT, { remote, name: 'pty-write', payload: { id, data } })
}

export function resizeTerminal(remote: string, id: string, cols: number, rows: number): void {
  window.holi.plugin.send(AGENT, { remote, name: 'pty-resize', payload: { id, cols, rows } })
}

export function updateTerminalAppearance(remote: string, id: string, appearance: object): void {
  window.holi.plugin.send(AGENT, { remote, name: 'pty-appearance', payload: { id, appearance } })
}
