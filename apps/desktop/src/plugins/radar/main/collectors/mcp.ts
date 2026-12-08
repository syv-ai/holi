/**
 * Connected tools (docs/features/radar.md, Connected tools): a work tracker, or
 * any tool with an MCP server, read by a Claude Code background session
 * started with the person's MCP config. Holi's agent sessions see neither
 * `~/.claude` nor claude.ai's connectors, so the config is named in
 * settings, with the rules that let the run use those servers unattended.
 * The run reads, reports with `holi radar report`, and is stopped.
 *
 * Claude Code only, as triage is.
 */
import { CapabilityError } from '../../../../main/plugin-api'
import { parseReport, REPORT_PROMPT, REPORT_SYSTEM } from '../../shared/report'
import type { Signal } from '../../shared/signal'
import type { Launched } from '../triage'
import { MINUTE, type Collector } from './types'

const RUN_LIMIT_MS = 10 * MINUTE

const DENY = [
  'Read',
  'Edit',
  'Write',
  'Glob',
  'Grep',
  'NotebookEdit',
  'WebFetch',
  'WebSearch',
  'Agent',
  'Task',
  'Monitor',
]

interface McpConfig {
  /** An absolute path to an MCP config, as `claude --mcp-config` takes it. */
  path: string
  /** Permission rules for its tools (`mcp__tracker`). */
  allow: readonly string[]
}

export interface McpDeps {
  config(): Promise<McpConfig | null>
  provider(): Promise<string>
  launch(args: {
    name: string
    prompt: string
    system: string
    allow: string[]
    deny: string[]
    mcpConfig: string
  }): Promise<Launched>
  stop(session: string): Promise<unknown>
}

export interface McpCollector extends Collector {
  /** The run's answer (`holi radar report`). */
  report(session: string, json: string, now: number): { items: number }
  turnEnded(session: string): void
}

export function mcpCollector(deps: McpDeps): McpCollector {
  let pending: {
    session: string
    settle(result: { signals: Signal[] } | { error: string }): void
  } | null = null

  return {
    source: 'mcp',
    everyMs: 60 * MINUTE,
    async sweep({ previous }) {
      const config = await deps.config()
      if (config === null) return { ok: false, off: 'No connected tools are set up' }
      if ((await deps.provider()) !== 'claude') {
        return {
          ok: false,
          off: 'Connected tools are read by Claude Code, which is not the vault’s agent',
        }
      }
      const res = await deps.launch({
        name: 'Radar · connected tools',
        system: REPORT_SYSTEM,
        prompt: REPORT_PROMPT,
        allow: [...config.allow, 'Bash(holi radar report:*)'],
        deny: DENY,
        mcpConfig: config.path,
      })
      if (!res.ok) return { ok: false, error: res.message }
      const outcome = await new Promise<{ signals: Signal[] } | { error: string }>((resolve) => {
        const timer = setTimeout(
          () => settle({ error: 'The run reported nothing in ten minutes' }),
          RUN_LIMIT_MS,
        )
        const settle = (result: { signals: Signal[] } | { error: string }) => {
          clearTimeout(timer)
          pending = null
          resolve(result)
        }
        pending = { session: res.sessionId, settle }
      })
      await deps.stop(res.sessionId).catch(() => undefined)
      if ('error' in outcome) return { ok: false, error: outcome.error }
      // An item is as old as Radar has known it.
      const signals = outcome.signals.map((s) => ({
        ...s,
        at: previous.find((p) => p.id === s.id)?.at ?? s.at,
      }))
      return { ok: true, signals }
    },
    report(session, json, now) {
      if (pending === null || pending.session !== session) {
        throw new CapabilityError('FORBIDDEN', 'only Radar’s own connected-tools run reports')
      }
      let signals: Signal[]
      try {
        signals = parseReport(json, now)
      } catch (e) {
        throw new CapabilityError('BAD_REQUEST', (e as Error).message)
      }
      pending.settle({ signals })
      return { items: signals.length }
    },
    turnEnded(session) {
      // A turn that ended without a report: the run is done, and said nothing.
      if (pending?.session === session) {
        const p = pending
        setTimeout(() => {
          if (pending === p) p.settle({ error: 'The run ended without reporting' })
        }, 5_000)
      }
    },
  }
}
