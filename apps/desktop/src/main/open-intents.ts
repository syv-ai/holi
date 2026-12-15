export type OpenProvenance = 'displayed-only' | 'user'

export type OpenIntent =
  | {
      channel: 'vault:open'
      remote: string
      path: string
      heading?: string
      focus?: false
      provenance: OpenProvenance
      requestId: string
    }
  | {
      channel: 'vault:navigate'
      remote: string
      plugin: string
      name: string
      payload: unknown
    }

export function createOpenIntentQueue() {
  const held: OpenIntent[] = []

  return {
    send(intent: OpenIntent, ready: boolean, dispatch: (intent: OpenIntent) => void): void {
      if (ready) dispatch(intent)
      else held.push(intent)
    },
    drain(dispatch: (intent: OpenIntent) => void): void {
      for (const intent of held.splice(0)) dispatch(intent)
    },
  }
}
