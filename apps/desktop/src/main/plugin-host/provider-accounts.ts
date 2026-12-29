import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { SafeStorageLike } from '../plugin-api'
import type { ProviderServiceKind } from '@holi/shared'

export interface ProviderAccountBinding {
  remote: string
  kind: ProviderServiceKind
  provider: string
  account: string
  resources: Record<string, string[]>
}

export interface ProviderAccounts {
  register(plugin: string, account: string, secret: string): Promise<void>
  secret(plugin: string, account: string): Promise<string | null>
  bind(binding: ProviderAccountBinding): Promise<void>
  binding(
    binding: Omit<ProviderAccountBinding, 'resources'>,
  ): Promise<ProviderAccountBinding | null>
  unlink(binding: Omit<ProviderAccountBinding, 'resources'>): Promise<void>
  remove(plugin: string, account: string): Promise<void>
}

interface Data {
  accounts: Record<string, { secret: string }>
  bindings: ProviderAccountBinding[]
}

const VERSION = 1

export function createProviderAccounts(file: string, storage: SafeStorageLike): ProviderAccounts {
  let queue = Promise.resolve()
  const key = (plugin: string, account: string) => JSON.stringify([plugin, account])
  const bindingKey = (b: Omit<ProviderAccountBinding, 'resources'>) =>
    JSON.stringify([b.remote, b.kind, b.provider, b.account])
  const empty = (): Data => ({ accounts: {}, bindings: [] })
  const read = async (): Promise<Data> => {
    if (!storage.isEncryptionAvailable()) throw new Error('secure storage unavailable')
    let text: string
    try {
      text = await readFile(file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return empty()
      throw new Error('provider account registry unavailable')
    }
    try {
      const envelope = JSON.parse(text) as { v?: unknown; data?: unknown }
      if (envelope.v !== VERSION || typeof envelope.data !== 'string') throw new Error()
      const parsed = JSON.parse(storage.decryptString(Buffer.from(envelope.data, 'base64'))) as Data
      if (!parsed || typeof parsed.accounts !== 'object' || !Array.isArray(parsed.bindings))
        throw new Error()
      return parsed
    } catch {
      throw new Error('provider account registry unavailable')
    }
  }
  const write = async (data: Data): Promise<void> => {
    if (!storage.isEncryptionAvailable()) throw new Error('secure storage unavailable')
    const envelope = JSON.stringify({
      v: VERSION,
      data: storage.encryptString(JSON.stringify(data)).toString('base64'),
    })
    await mkdir(dirname(file), { recursive: true, mode: 0o700 })
    const temp = `${file}.${randomUUID()}.tmp`
    await writeFile(temp, envelope, { mode: 0o600, flag: 'wx' })
    await rename(temp, file)
  }
  const transact = <T>(fn: (data: Data) => T | Promise<T>): Promise<T> => {
    const run = queue.then(async () => {
      if (!storage.isEncryptionAvailable()) throw new Error('secure storage unavailable')
      const data = await read()
      const result = await fn(data)
      await write(data)
      return result
    })
    queue = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }
  return {
    register: (plugin, account, secret) =>
      transact((data) => {
        data.accounts[key(plugin, account)] = { secret }
      }),
    secret: async (plugin, account) => {
      await queue
      const data = await read()
      if (
        !data.bindings.some((binding) => binding.provider === plugin && binding.account === account)
      )
        return null
      return data.accounts[key(plugin, account)]?.secret ?? null
    },
    bind: (binding) =>
      transact((data) => {
        if (!Object.hasOwn(data.accounts, key(binding.provider, binding.account)))
          throw new Error('provider account is not registered')
        const id = bindingKey(binding)
        data.bindings = data.bindings.filter((item) => bindingKey(item) !== id)
        data.bindings.push({ ...binding, resources: structuredClone(binding.resources) })
      }),
    binding: async (request) => {
      await queue
      const found = (await read()).bindings.find((item) => bindingKey(item) === bindingKey(request))
      return found ? structuredClone(found) : null
    },
    unlink: (request) =>
      transact((data) => {
        data.bindings = data.bindings.filter((item) => bindingKey(item) !== bindingKey(request))
      }),
    remove: (plugin, account) =>
      transact((data) => {
        delete data.accounts[key(plugin, account)]
        data.bindings = data.bindings.filter(
          (item) => item.provider !== plugin || item.account !== account,
        )
      }),
  }
}
