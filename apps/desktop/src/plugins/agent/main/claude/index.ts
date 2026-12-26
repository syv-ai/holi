import { dirname, join } from 'node:path'
import { PLUGIN_COMMANDS_DIR } from '@holi/shared'
import type { BackgroundProvider } from '../provider'
import {
  buildAgentEnv,
  createClaudeCli,
  NOT_INSTALLED,
  resolveClaudeBin,
  terminalCommand,
} from './cli'
import { resolveVaultAgentConfig, SIGN_IN_NOTICE, takeFirstSpawn } from './config-dir'
import {
  isLive,
  parseListing,
  readContextPercent,
  readModelName,
  summarise,
  watchConfigDir,
} from './listing'
import { postToSession } from './messaging'
import { registerAgentRoutes } from './routes'
import { claudeSeed } from './seed'
import { claudeJobCommand, readClaudeJobEvent } from './jobs'

export interface ClaudeProviderDeps {
  userData: string
  holiBin(): string
  systemPrefersDark(): boolean
  resolveBin?: () => string | null
}

export function claudeProvider(deps: ClaudeProviderDeps): BackgroundProvider {
  const resolveBin = deps.resolveBin ?? (() => resolveClaudeBin())
  const configs = new Map<string, string>()
  return {
    id: 'claude',
    label: 'Claude Code',
    notInstalled: NOT_INSTALLED,
    installed: () => resolveBin() !== null,
    configure: async ({ remote, root }) => {
      const config = await resolveVaultAgentConfig({
        trustWorkspace: resolveBin() !== null,
        userDataDir: deps.userData,
        remote,
        root,
        systemPrefersDark: deps.systemPrefersDark(),
        env: {
          HOLI_BIN: deps.holiBin(),
          PATH: Object.entries(
            buildAgentEnv(process.env, {
              binDir: dirname(deps.holiBin()),
              commandsDir: join(root, PLUGIN_COMMANDS_DIR),
            }),
          ).find(([key]) => key.toUpperCase() === 'PATH')![1],
        },
      })
      configs.set(root, config.dir)
      return config
    },
    terminal: (target, opts = {}) =>
      terminalCommand(target, opts.attach, resolveBin, opts.fork, opts.login),
    firstSpawn: { take: takeFirstSpawn, notice: SIGN_IN_NOTICE },
    seed: claudeSeed,
    capabilities: {
      documentContext: true,
      asksFirst: true,
      jobs: {
        command(run) {
          const configDir = configs.get(run.root)
          if (configDir === undefined) throw new Error('The Claude vault is not configured.')
          return claudeJobCommand(resolveBin(), run, configDir)
        },
        event: readClaudeJobEvent,
      },
      vaultRun: { holiCommands: true, beyondRules: 'asks', reports: 'command' },
      background: {
        cli: createClaudeCli({ resolveBin }),
        parseListing,
        isLive,
        summarise,
        watch: watchConfigDir,
        message: (channel, text, signal) => postToSession(channel, text, undefined, signal),
      },
      turns: { routes: registerAgentRoutes },
      status: { contextPercent: readContextPercent, model: readModelName },
    },
  }
}
