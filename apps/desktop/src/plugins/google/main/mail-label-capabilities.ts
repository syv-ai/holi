import type { MailLabelId, MailLabelPreferences } from '../shared/mail-labels'

export type MailLabelCoordinator = ReturnType<typeof import('./mail-labels').createMailLabels>

export function createMailLabelCapabilities<TAccounts>(dependencies: {
  coordinator: MailLabelCoordinator
  accounts: TAccounts
  connectionFor: (accounts: TAccounts, vault: string, expectedAccountSub: string) => Promise<string>
}) {
  const connection = async (vault: string, expectedAccountSub: string) => {
    if (!vault || !expectedAccountSub) throw new Error('Google connection is required')
    const id = await dependencies.connectionFor(dependencies.accounts, vault, expectedAccountSub)
    if (!id) throw new Error('Google connection is required')
    return id
  }
  return {
    async mailLabels(vault: string, expectedAccountSub: string, ids: string[]) {
      if (!Array.isArray(ids) || ids.length > 200 || ids.some((id) => !id || id.length > 256))
        throw new Error('Invalid mail thread ids')
      const connectionId = await connection(vault, expectedAccountSub)
      return Object.fromEntries(
        await Promise.all(ids.map(async (threadId) => [threadId,
          await dependencies.coordinator.read(connectionId, threadId)])),
      )
    },
    async changeMailLabel(
      vault: string,
      expectedAccountSub: string,
      input: { threadId: string; label: MailLabelId; present: boolean; expectedRevision: number },
    ) {
      if (!input.threadId || input.threadId.length > 256 || !Number.isInteger(input.expectedRevision))
        throw new Error('Invalid mail label change')
      const connectionId = await connection(vault, expectedAccountSub)
      return dependencies.coordinator.change(connectionId, input.threadId, input.label,
        input.present, input.expectedRevision)
    },
    async mailLabelPreferences(vault: string, expectedAccountSub: string) {
      return dependencies.coordinator.preferences(await connection(vault, expectedAccountSub))
    },
    async setMailLabelPreferences(
      vault: string,
      expectedAccountSub: string,
      preferences: Omit<MailLabelPreferences, 'revision'>,
      expectedRevision: number,
      expectedProvider: string,
    ) {
      return dependencies.coordinator.setPreferences(
        await connection(vault, expectedAccountSub), preferences, expectedRevision, expectedProvider,
      )
    },
    async complete(vault: string, expectedAccountSub: string, threadId: string, expectedRevision: number) {
      return dependencies.coordinator.complete(
        await connection(vault, expectedAccountSub), threadId, expectedRevision,
      )
    },
  }
}
