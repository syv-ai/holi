import { capClient, trpc } from '@/plugin-api'
import type { communityCapabilities } from '../main/capabilities'

export const communityCap = capClient<ReturnType<typeof communityCapabilities>>('community')

export async function setPluginSwitch(remote: string, id: string, on: boolean): Promise<void> {
  const settings = await trpc.settings.read.query({ remote })
  await trpc.settings.write.mutate({
    remote,
    committedJson: JSON.stringify({ plugins: { ...settings.plugins.vault, [id]: on } }),
  })
}

export const fingerprintForDisplay = (input: {
  remote: string
  path: string
  ownerToken: string
}) => trpc.subscriptions.fingerprintForDisplay.query(input)

export const acknowledgeDisplay = (input: { remote: string; path: string; receipt: string }) =>
  trpc.subscriptions.acknowledgeDisplay.mutate(input)
