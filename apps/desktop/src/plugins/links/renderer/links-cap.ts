import { capClient, trpc } from '@/plugin-api'
import type { linkCapabilities } from '../main/capabilities'

export const linksCap = capClient<ReturnType<typeof linkCapabilities>>('links')

export const readLinkFile = (remote: string, path: string): Promise<string> =>
  trpc.notes.read.query({ remote, path })
