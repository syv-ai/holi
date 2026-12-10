import type { PluginCtx } from '../../../../main/plugin-api'
import type { SessionSummary } from '../claude/listing'

export function createSessionLog(log: PluginCtx['log']): {
  sessions(next: readonly SessionSummary[]): void
  turnEnd(id: string): void
} {
  let known: Map<string, string> | null = null
  return {
    sessions(next) {
      const now = new Map(next.map((s) => [s.id, s.name]))
      if (known !== null) {
        for (const [id, name] of now) {
          if (!known.has(id)) log('info', `Session started: ${name}`)
        }
        for (const [id, name] of known) {
          if (!now.has(id)) log('info', `Session ended: ${name}`)
        }
      }
      known = now
    },
    turnEnd(id) {
      const name = known?.get(id)
      log('info', name === undefined ? 'Turn ended' : `Turn ended: ${name}`)
    },
  }
}
