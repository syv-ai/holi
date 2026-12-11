const EVENT_NAME = /^[a-z][a-z0-9-]*$/

export interface PluginEvent {
  remote: string
  name: string
  payload: unknown
}

export interface PluginEventsDeps {
  send(channel: string, event: PluginEvent): void
  listen(channel: string, handler: (message: unknown) => void): () => void
  liveRemote(): string | null
}

export interface PluginEvents {
  emit(remote: string, name: string, payload: unknown, guard?: () => boolean): void
  on(
    name: string,
    handler: (remote: string, payload: unknown) => void,
    deliveryGuard?: (remote: string, payload: unknown) => () => boolean,
  ): () => void
  cancelPending(): void
  drain(): Promise<void>
}

type EventQueue = {
  run(step: () => Promise<void>): void
  drain(): Promise<void>
}

function checkName(name: string): void {
  if (!EVENT_NAME.test(name)) throw new Error(`event name ${name} is not kebab-case`)
}

function isEvent(message: unknown): message is PluginEvent {
  if (typeof message !== 'object' || message === null) return false
  const m = message as Record<string, unknown>
  return typeof m['remote'] === 'string' && typeof m['name'] === 'string'
}

function queue(label: string): EventQueue {
  let tail: Promise<void> = Promise.resolve()
  return {
    run(step) {
      tail = tail.then(step).catch((err) => console.error(`[plugins] ${label}:`, err))
    },
    drain: () => tail,
  }
}

export function pluginEvents(
  deps: PluginEventsDeps,
  id: string,
  runs?: (remote: string) => Promise<boolean>,
  generation?: () => number,
  allowed: () => boolean = () => true,
): PluginEvents {
  const channel = `plugin:${id}`
  const outboundByRemote = new Map<string, EventQueue>()
  const inboundByRemote = new Map<string, EventQueue>()
  let epoch = {}
  const channelQueue = (queues: Map<string, EventQueue>, remote: string, label: string) => {
    let run = queues.get(remote)
    if (run === undefined) {
      run = queue(`${id} ${label} ${remote}`)
      queues.set(remote, run)
    }
    return run
  }
  return {
    cancelPending() {
      epoch = {}
      outboundByRemote.clear()
      inboundByRemote.clear()
    },
    async drain() {
      await Promise.all([...outboundByRemote.values()].map((work) => work.drain()))
    },
    emit(remote, name, payload, guard) {
      checkName(name)
      if (!allowed()) return
      const event = { remote, name, payload }
      if (runs === undefined) {
        if (guard === undefined || guard()) deps.send(channel, event)
        return
      }
      const owner = epoch
      const at = generation?.()
      const current = () =>
        epoch === owner &&
        allowed() &&
        (generation === undefined || generation() === at) &&
        (guard === undefined || guard())
      channelQueue(outboundByRemote, remote, 'event').run(async () => {
        if (current() && (await runs(remote)) && current()) deps.send(channel, event)
      })
    },
    on(name, handler, deliveryGuard) {
      checkName(name)
      let listening = true
      const undo = deps.listen(channel, (message) => {
        if (!isEvent(message) || message.name !== name) return
        if (message.remote !== deps.liveRemote()) return
        const owner = epoch
        const at = generation?.()
        const guard = deliveryGuard?.(message.remote, message.payload)
        const current = () =>
          listening &&
          epoch === owner &&
          allowed() &&
          message.remote === deps.liveRemote() &&
          (generation === undefined || generation() === at) &&
          (guard === undefined || guard())
        channelQueue(inboundByRemote, message.remote, 'message').run(async () => {
          if (current() && (runs === undefined || (await runs(message.remote))) && current())
            handler(message.remote, message.payload)
        })
      })
      return () => {
        listening = false
        undo()
      }
    },
  }
}
