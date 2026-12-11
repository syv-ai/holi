import type { JsonFileStore } from '../../../../main/plugin-api'
import { bindAgentBinEnv, buildAgentEnv } from '../claude/cli'
import { GENERATION_ENV, SESSION_ENV, VAULT_ROOT_ENV } from '../codex'
import type { AgentProvider, TerminalOpts } from '../provider'
import {
  harnessArgs,
  harnessRefusal,
  INTEGRATIONS,
  isIntegration,
  notFound,
  PRESETS,
  presetOf,
  resolveHarnessBin,
  type Harness,
  type HarnessFile,
  type HarnessIntegration,
  type HarnessOpts,
} from './record'

const optsOf = (opts: TerminalOpts): HarnessOpts => ({
  ...(opts.prompt === undefined ? {} : { prompt: opts.prompt }),
  ...(opts.resume === undefined ? {} : { resume: opts.resume }),
})

/** @public */
export function harnessProvider(
  h: Harness,
  resolve: (bin: string) => string | null = (bin) => resolveHarnessBin(bin),
): AgentProvider {
  return {
    id: h.id,
    label: h.label,
    custom: true,
    notInstalled: notFound(h),
    installed: () => resolve(h.command.bin) !== null,
    configure: async ({ root }) => ({ dir: root }),
    refuses: (opts) => harnessRefusal(h, optsOf(opts)),
    unattended: `${h.label} runs only in a terminal you watch. Holis, automations and Create vault app need Claude Code, Codex or Pi as this machine's default agent.`,
    terminal(target, opts = {}) {
      const path = resolve(h.command.bin)
      if (path === null) return null
      const env = buildAgentEnv({ ...process.env, ...h.env }, { binDir: target.binDir })
      delete env[SESSION_ENV]
      if (opts.session !== undefined) env[SESSION_ENV] = opts.session
      return { bin: path, args: harnessArgs(h, optsOf(opts)), env }
    },
    capabilities: {},
  }
}

/** @public */
export function withPreset<P extends AgentProvider>(base: P, current: () => Harness): P {
  const preset = presetOf(base.id)
  const passes = base.id !== 'claude'
  return {
    ...base,
    get label() {
      return current().label
    },
    get notInstalled() {
      const h = current()
      return preset !== undefined && h.command.bin === preset.command.bin
        ? base.notInstalled
        : notFound(h)
    },
    terminal(target, opts) {
      const command = base.terminal(target, opts)
      if (command === null || !passes) return command
      const h = current()
      return {
        bin: command.bin,
        args: [...h.command.args, ...command.args],
        env: bindAgentBinEnv(
          {
            ...command.env,
            ...h.env,
            ...(base.id === 'codex'
              ? {
                  [SESSION_ENV]: command.env[SESSION_ENV],
                  [GENERATION_ENV]: command.env[GENERATION_ENV],
                  [VAULT_ROOT_ENV]: command.env[VAULT_ROOT_ENV],
                }
              : {}),
            ...(base.id === 'codex' && opts?.fence !== undefined
              ? { CODEX_HOME: command.env.CODEX_HOME }
              : {}),
          },
          target.binDir,
        ),
      }
    },
  }
}

const presetBin =
  (id: HarnessIntegration, current: () => Harness, own: () => string | null) =>
  (): string | null => {
    const bin = current().command.bin
    return bin === presetOf(id)?.command.bin ? own() : resolveHarnessBin(bin)
  }

interface HarnessView {
  harness: Harness
  builtIn: boolean
  edited: boolean
}

interface HarnessFileStatus {
  ignored: number
  unreadable: string | null
}

export interface HarnessRegistry {
  dispose(): Promise<void>
  subscribe(listener: () => void): () => void
  providers(): readonly AgentProvider[]
  get(id: string): Harness | undefined
  resolve(id: string): string | null
  list(): readonly HarnessView[]
  status(): HarnessFileStatus
  reload(): Promise<void>
  save(h: Harness, create: boolean): Promise<void>
  remove(id: string): Promise<void>
  reset(): Promise<void>
}

export interface HarnessRegistryDeps {
  store: Pick<JsonFileStore<HarnessFile>, 'read' | 'update'>
  builtIns: Record<
    HarnessIntegration,
    (current: () => Harness, bin: () => string | null) => AgentProvider
  >
  bins?: Partial<Record<HarnessIntegration, () => string | null>>
  custom?: (h: Harness) => AgentProvider
  keepBad?: () => Promise<void>
}

const same = (a: Harness, b: Harness): boolean => JSON.stringify(a) === JSON.stringify(b)

interface HarnessConfigOwner {
  ready(): Promise<void>
  current(): HarnessFile
  subscribe(listener: () => void): () => void
  reload(): Promise<void>
  save(harness: Harness, create: boolean): Promise<void>
  remove(id: string): Promise<void>
  reset(): Promise<void>
  drain(): Promise<void>
}

const owners = new Map<string, { owner: HarnessConfigOwner; references: number }>()

function createConfigOwner(deps: HarnessRegistryDeps): HarnessConfigOwner {
  const keepBad = deps.keepBad ?? (async () => {})
  let file: HarnessFile = { version: 1, harnesses: [] }
  const listeners = new Set<() => void>()
  let queue: Promise<void> = Promise.resolve()
  const enqueue = <T>(operation: () => Promise<T>): Promise<T> => {
    const task = queue.then(operation)
    queue = task.then(
      () => {},
      () => {},
    )
    return task
  }
  const apply = (next: HarnessFile, notify = true): void => {
    file = next
    if (notify) for (const listener of listeners) listener()
  }
  const initial = enqueue(async () => apply(await deps.store.read(), false))
  const write = (change: (current: HarnessFile) => HarnessFile['harnesses']): Promise<void> =>
    enqueue(async () => {
      await initial
      const next = await deps.store.update(async (current) => {
        if (current.unreadable !== undefined) {
          throw new Error(
            `Holi could not read this machine's agents file. ${current.unreadable} It changes nothing in it until you fix the file, or reset it in Settings, General, Agents.`,
          )
        }
        if ((current.ignored ?? 0) > 0) await keepBad()
        return { version: 1, harnesses: change(current) }
      })
      apply(next)
    })
  return {
    ready: () => initial,
    current: () => file,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    reload: () =>
      enqueue(async () => {
        await initial
        apply(await deps.store.read())
      }),
    save: (h, create) =>
      write((current) => {
        const exists = current.harnesses.some((item) => item.id === h.id) || isIntegration(h.id)
        if (create && exists)
          throw new Error(`An agent with the id ${h.id} exists. Choose another.`)
        if (!create && !exists) throw new Error(`There is no agent ${h.id} to change.`)
        const preset = presetOf(h.id)
        const rest = current.harnesses.filter((item) => item.id !== h.id)
        if (preset !== undefined && same(h, preset)) return rest
        if (!current.harnesses.some((item) => item.id === h.id)) return [...rest, h]
        return current.harnesses.map((item) => (item.id === h.id ? h : item))
      }),
    remove: (id) =>
      write((current) => {
        if (!isIntegration(id) && !current.harnesses.some((item) => item.id === id)) {
          throw new Error(`There is no agent ${id}.`)
        }
        return current.harnesses.filter((item) => item.id !== id)
      }),
    reset: () =>
      enqueue(async () => {
        await initial
        const next = await deps.store.update(async () => {
          await keepBad()
          return { version: 1, harnesses: [] }
        })
        apply(next)
      }),
    drain: () => queue,
  }
}

export async function acquireHarnessRegistry(
  key: string,
  deps: HarnessRegistryDeps,
): Promise<HarnessRegistry> {
  let entry = owners.get(key)
  if (entry === undefined) {
    entry = { owner: createConfigOwner(deps), references: 0 }
    owners.set(key, entry)
  }
  entry.references += 1
  let registry: HarnessRegistry
  try {
    registry = await createHarnessRegistry(deps, entry.owner)
  } catch (err) {
    entry.references -= 1
    if (entry.references === 0) {
      await entry.owner.drain()
      if (owners.get(key) === entry && entry.references === 0) owners.delete(key)
    }
    throw err
  }
  let released = false
  return {
    ...registry,
    async dispose() {
      if (released) return
      released = true
      await registry.dispose()
      entry!.references -= 1
      if (entry!.references === 0) {
        await entry!.owner.drain()
        if (owners.get(key) === entry && entry!.references === 0) owners.delete(key)
      }
    },
  }
}

/** @public */
export async function createHarnessRegistry(
  deps: HarnessRegistryDeps,
  owner: HarnessConfigOwner = createConfigOwner(deps),
): Promise<HarnessRegistry> {
  await owner.ready()
  const custom = deps.custom ?? ((h: Harness) => harnessProvider(h))
  let added: AgentProvider[] = []
  const currentFile = (): HarnessFile => owner.current()
  const presetNow = (id: HarnessIntegration): Harness =>
    currentFile().harnesses.find((h) => h.id === id && h.integration === id) ?? presetOf(id)!
  const bins = Object.fromEntries(
    INTEGRATIONS.map((id) => [
      id,
      presetBin(
        id,
        () => presetNow(id),
        deps.bins?.[id] ?? (() => resolveHarnessBin(presetOf(id)!.command.bin)),
      ),
    ]),
  ) as Record<HarnessIntegration, () => string | null>
  const builtIns = INTEGRATIONS.map((id) => deps.builtIns[id](() => presetNow(id), bins[id]))
  const listeners = new Set<() => void>()
  const refresh = (): void => {
    added = currentFile()
      .harnesses.filter((h) => h.integration === undefined)
      .map(custom)
    for (const listener of listeners) listener()
  }
  refresh()
  const unsubscribe = owner.subscribe(refresh)
  let disposed = false
  const get = (id: string): Harness | undefined =>
    isIntegration(id) ? presetNow(id) : currentFile().harnesses.find((h) => h.id === id)
  const admitConfigOperation = (): boolean => !disposed
  const closed = (): Promise<never> => Promise.reject(new Error('Harness registry is disposed.'))

  return {
    async dispose() {
      if (disposed) return
      disposed = true
      unsubscribe()
      listeners.clear()
      await owner.drain()
    },
    subscribe(listener) {
      if (disposed) return () => {}
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    providers: () => [...builtIns, ...added],
    get,
    resolve: (id) => {
      if (isIntegration(id)) return bins[id]()
      const h = get(id)
      return h === undefined ? null : resolveHarnessBin(h.command.bin)
    },
    list: () => [
      ...PRESETS.map((p) => {
        const harness = presetNow(p.integration!)
        return { harness, builtIn: true, edited: !same(harness, p) }
      }),
      ...currentFile()
        .harnesses.filter((h) => h.integration === undefined)
        .map((harness) => ({ harness, builtIn: false, edited: false })),
    ],
    status: () => ({
      ignored: currentFile().ignored ?? 0,
      unreadable: currentFile().unreadable ?? null,
    }),
    reload: () => (admitConfigOperation() ? owner.reload() : closed()),
    save: (h, create) => (admitConfigOperation() ? owner.save(h, create) : closed()),
    remove: (id) => (admitConfigOperation() ? owner.remove(id) : closed()),
    reset: () => (admitConfigOperation() ? owner.reset() : closed()),
  }
}
