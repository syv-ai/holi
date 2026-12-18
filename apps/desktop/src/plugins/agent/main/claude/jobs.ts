import { buildAgentEnv } from './cli'
import type { JobEvent, JobRun, TerminalCommand } from '../provider'

export function claudeJobCommand(
  bin: string | null,
  run: JobRun,
  configDir: string,
): TerminalCommand | null {
  if (bin === null) return null
  if (run.noTools !== true) throw new Error('Claude print jobs require tools disabled.')
  return {
    bin,
    args: [
      '--print',
      '--output-format',
      'json',
      '--tools',
      '',
      '--strict-mcp-config',
      '--mcp-config',
      '{"mcpServers":{}}',
      '--disable-slash-commands',
      '--setting-sources',
      '',
      '--settings',
      '{"disableAllHooks":true}',
      '--no-session-persistence',
      ...(run.model === undefined ? [] : ['--model', run.model]),
      '--',
      run.prompt,
    ],
    env: buildAgentEnv(process.env, { configDir }),
  }
}

export function readClaudeJobEvent(line: string): JobEvent | null {
  let value: unknown
  try {
    value = JSON.parse(line)
  } catch {
    return null
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  const result = value as Record<string, unknown>
  if (result.type !== 'result') return null
  return result.subtype === 'success' &&
    result.is_error === false &&
    (result.stop_reason === undefined || result.stop_reason === 'end_turn') &&
    typeof result.result === 'string'
    ? { kind: 'turn-completed', output: result.result }
    : { kind: 'turn-failed', message: 'Claude did not return a successful final response.' }
}
