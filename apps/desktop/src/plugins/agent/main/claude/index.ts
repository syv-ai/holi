import { dirname } from 'node:path'
import type { BackgroundProvider } from '../provider'
import {
  buildAgentEnv,
  createClaudeCli,
  NOT_INSTALLED,
  pluginCommandsDir,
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
  const configs = new Map<string, { dir: string; commandsDir: string | null }>()
  const provider: BackgroundProvider = {
    id: 'claude',
    label: 'Claude Code',
    notInstalled: NOT_INSTALLED,
    installed: () => resolveBin() !== null,
    configure: async ({ remote, root }) => {
      const commandsDir = pluginCommandsDir(root)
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
              commandsDir,
            }),
          ).find(([key]) => key.toUpperCase() === 'PATH')![1],
        },
      })
      configs.set(root, { dir: config.dir, commandsDir })
      return config
    },
    refresh: async (vault) => {
      const config = configs.get(vault.root)
      if (config === undefined || config.commandsDir === pluginCommandsDir(vault.root)) return
      await provider.configure(vault)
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
          const configDir = configs.get(run.root)?.dir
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
  return provider
}
