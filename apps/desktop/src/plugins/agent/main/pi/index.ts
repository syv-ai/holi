import { homedir } from 'node:os'
import { join } from 'node:path'
import { resolveBin } from '../../../../main/plugin-api'
import { buildPiEnv } from './env'
import { SCRATCHPAD_GUIDANCE } from '../../shared/scratchpad-guidance'
import type { AgentProvider } from '../provider'

/** @public */
export const NOT_INSTALLED =
  'Pi is not installed. Install it with `npm install -g @earendil-works/pi-coding-agent`.'

const CONVERSATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface PiProviderDeps {
  resolveBin?: () => string | null
  env?: () => Readonly<Record<string, string>>
}

export function piCommand(deps: PiProviderDeps = {}) {
  return {
    bin: deps.resolveBin ?? (() => resolveBin('pi')),
    env: (binDir: string | null | undefined): Record<string, string> =>
      buildPiEnv({ ...process.env, ...deps.env?.() }, { binDir }),
  }
}

export function piProvider(deps: PiProviderDeps = {}): AgentProvider {
  const { bin, env: envFor } = piCommand(deps)
  return {
    id: 'pi',
    label: 'Pi',
    notInstalled: NOT_INSTALLED,
    installed: () => bin() !== null,
    namesConversation: true,
    configure: async () => ({ dir: process.env.PI_CODING_AGENT_DIR ?? join(homedir(), '.pi') }),
    terminal: (target, opts = {}) => {
      const path = bin()
      if (path === null) return null
      const conversation = opts.conversation
      const args =
        opts.resume === 'pick'
          ? ['--resume']
          : opts.fork !== undefined && CONVERSATION_ID.test(opts.fork)
            ? [
                '--fork',
                opts.fork,
                ...(conversation && CONVERSATION_ID.test(conversation)
                  ? ['--session-id', conversation]
                  : []),
              ]
            : opts.resume !== undefined && CONVERSATION_ID.test(opts.resume)
              ? ['--session-id', opts.resume]
              : conversation !== undefined && CONVERSATION_ID.test(conversation)
                ? ['--session-id', conversation]
                : []
      const supplements = [SCRATCHPAD_GUIDANCE, opts.appendSystemPrompt]
        .filter((text): text is string => text !== undefined && text.trim() !== '')
        .join('\n\n')
      args.push('--append-system-prompt', supplements)
      if (opts.prompt !== undefined && opts.prompt.trim() !== '') args.push('--', opts.prompt)
      return {
        bin: path,
        args,
        env: envFor(target.binDir),
      }
    },
    capabilities: { fenced: 'folder', documentContext: true },
  }
}
