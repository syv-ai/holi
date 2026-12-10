import { useSetAtom } from 'jotai'
import { splitAnswersByTarget, type PluginSettings } from '@holi/shared'
import { trpc } from '@/lib/trpc'
import { activeRemoteAtom, addVaultAtom, createVaultAtom, loadVaultsAtom } from '@/state/vaults'

export interface RitualActions {
  create(input: { name: string; owner: string }): Promise<string>
  join(remote: string): Promise<void>
  saveAnswers(remote: string, answers: Record<string, unknown>): Promise<void>
  open(remote: string | null): Promise<void>
}

function answersPatch(answers: Record<string, unknown>) {
  const plugins = answers.plugins as PluginSettings | undefined
  return splitAnswersByTarget(
    plugins === undefined ? answers : { ...answers, plugins: plugins.vault },
  )
}

export function useRitualActions(dryRun: boolean, onDone?: () => void): RitualActions {
  const createVault = useSetAtom(createVaultAtom)
  const addVault = useSetAtom(addVaultAtom)
  const setActiveRemote = useSetAtom(activeRemoteAtom)
  const loadVaults = useSetAtom(loadVaultsAtom)

  if (dryRun) {
    return {
      create: async ({ name, owner }) => `${owner || 'you'}/${name}`,
      join: async () => onDone?.(),
      saveAnswers: async () => {},
      open: async () => onDone?.(),
    }
  }

  return {
    create: (input) => createVault(input),
    join: async (remote) => void (await addVault(remote)),
    saveAnswers: async (remote, answers) => {
      const { committed, local } = answersPatch(answers)
      try {
        const { warnings } = await trpc.settings.write.mutate({
          remote,
          committedJson: JSON.stringify(committed),
          localJson: JSON.stringify(local),
        })
        if (warnings.length > 0) console.warn(`[settings] ${warnings.join('; ')}`)
      } catch (err) {
        console.warn(
          `[settings] could not save your choices: ${err instanceof Error ? err.message : String(err)}`,
        )
      }
    },
    open: async (remote) => {
      if (remote !== null) setActiveRemote(remote)
      await loadVaults()
      onDone?.()
    },
  }
}
