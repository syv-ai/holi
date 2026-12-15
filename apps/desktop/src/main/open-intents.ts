export type OpenProvenance = 'displayed-only' | 'user'

export type OpenIntent =
  | {
      channel: 'vault:open'
      remote: string
      path: string
      heading?: string
      focus?: false
      provenance?: OpenProvenance
      requestId?: string
    }
  | {
      channel: 'vault:navigate'
      provenance?: OpenProvenance
      remote: string
      plugin: string
      name: string
      payload: unknown
    }

type HeldIntent = {
  intent: OpenIntent
  valid: () => boolean
  onExpired: () => void
}

export function createOpenIntentQueue() {
  const held: HeldIntent[] = []

  const dispatchIfValid = (entry: HeldIntent, dispatch: (intent: OpenIntent) => void): void => {
    if (entry.valid()) dispatch(entry.intent)
    else entry.onExpired()
  }

  return {
    send(
      intent: OpenIntent,
      ready: boolean,
      dispatch: (intent: OpenIntent) => void,
      valid: () => boolean = () => true,
      onExpired: () => void = () => {},
    ): void {
      const entry = { intent, valid, onExpired }
      if (ready) dispatchIfValid(entry, dispatch)
      else held.push(entry)
    },
    drain(dispatch: (intent: OpenIntent) => void): void {
      for (const entry of held.splice(0)) dispatchIfValid(entry, dispatch)
    },
  }
}
