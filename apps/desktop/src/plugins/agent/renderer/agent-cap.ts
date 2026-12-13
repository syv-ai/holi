import { capClient, trpc } from '@/plugin-api'
import type { agentCapabilities } from '../main/host/capabilities'
import type { inboxCapabilities } from '../main/inbox/capabilities'

export const agentCap = capClient<
  ReturnType<typeof agentCapabilities> & ReturnType<typeof inboxCapabilities>
>('agent')

export const readAgentMemory = (remote: string, path: string): Promise<string> =>
  trpc.notes.read.query({ remote, path })
