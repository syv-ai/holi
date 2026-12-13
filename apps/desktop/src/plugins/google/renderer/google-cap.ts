import { capClient, trpc } from '@/plugin-api'
import type { GoogleCapabilities } from '../main/capabilities'

export const googleCap = capClient<GoogleCapabilities>('google')

export const writeGoogleSettings = (input: { remote: string; localJson: string }) =>
  trpc.settings.write.mutate(input)

export const writeGoogleCalendarSettings = (input: {
  remote: string
  committedJson?: string
  localJson?: string
}) => trpc.settings.write.mutate(input)
