import type {
  ProviderOperation,
  ProviderOperationError,
  ProviderRequest,
  ProviderResult,
  ProviderService,
  ProviderServiceKind,
  ProviderValue,
  ResourceContactAddress,
  TaskCreateDraft,
  TaskSource,
} from '@holi/shared'
import { capClient, toast, type UiCapability } from '@/plugin-api'

export type ServiceProps<K extends ProviderServiceKind> = {
  service: ProviderService<K>
  remote: string
  visible?: boolean
  focused?: boolean
  source?: TaskSource
  contacts?: ProviderService<'contacts'>
}

type Service = { [K in ProviderServiceKind]: ProviderService<K> }[ProviderServiceKind]

export class ProviderExecutionError extends Error {
  constructor(readonly error: ProviderOperationError) {
    super(error.message)
    this.name = 'ProviderExecutionError'
  }
}
export const communications = capClient<{
  'communications.list': UiCapability<undefined, Service[]>
  'communications.availability': UiCapability<
    undefined,
    Partial<Record<ProviderServiceKind, ProviderOperationError>>
  >
  'communications.selections': UiCapability<
    undefined,
    Partial<
      Record<ProviderServiceKind, { provider: string; account: string; bindingId?: string } | null>
    >
  >
  'communications.select': UiCapability<
    {
      kind: ProviderServiceKind
      selection: { provider: string; account: string; bindingId?: string } | null
    },
    Partial<
      Record<ProviderServiceKind, { provider: string; account: string; bindingId?: string } | null>
    >
  >
  'communications.execute': UiCapability<
    {
      provider: string
      account: string
      kind: ProviderServiceKind
      operation: string
      request: unknown
      bindingId?: string
    },
    ProviderResult<unknown>
  >
}>('communications')

export async function execute<K extends ProviderServiceKind, O extends ProviderOperation<K>>(
  remote: string,
  service: ProviderService<K>,
  operation: O,
  request: ProviderRequest<K, O>,
): Promise<ProviderValue<K, O>> {
  const { kind, provider, account } = service
  const result = await communications.execute(remote, {
    kind,
    provider,
    account,
    ...(service.bindingId ? { bindingId: service.bindingId } : {}),
    operation: String(operation),
    request,
  })
  if (!result.ok) throw new ProviderExecutionError(result.error)
  return result.value as ProviderValue<K, O>
}

const tasks = capClient<{ 'tasks.create': UiCapability<TaskCreateDraft, { path: string }> }>(
  'tasks',
)
export async function createTask(
  remote: string,
  title: string,
  source: TaskSource,
  description = '',
): Promise<void> {
  try {
    await tasks.create(remote, { title, folder: '', source, description })
    toast.success('Task created')
  } catch {
    toast.error('Could not create task.')
  }
}

export async function contactSuggestions(
  remote: string,
  contacts: ProviderService<'contacts'>,
  query: string,
  signal?: AbortSignal,
): Promise<ResourceContactAddress[]> {
  const keyword = query.trim()
  if (!keyword || signal?.aborted) return []
  if (contacts.operations.includes('suggestions')) {
    if (signal) await new Promise<void>((resolve) => setTimeout(resolve, 250))
    if (signal?.aborted) return []
    const suggestions = await execute(remote, contacts, 'suggestions', { query: keyword })
    return signal?.aborted ? [] : suggestions
  }
  const term = keyword.toLowerCase()
  const found = new Map<string, ResourceContactAddress>()
  const addressBooks = await execute(remote, contacts, 'addressBooks', {})
  if (signal?.aborted) return []
  for (const addressBookId of addressBooks) {
    if (signal?.aborted) return []
    let cursor: string | undefined
    const seen = new Set<string>()
    do {
      if (signal?.aborted) return []
      const page = await execute(remote, contacts, 'contacts', { addressBookId, cursor })
      if (signal?.aborted) return []
      for (const person of page.items)
        for (const item of person.addresses) {
          const name = item.name || person.name
          if ((name + ' ' + item.address).toLowerCase().includes(term))
            found.set(item.address.toLowerCase(), { name, address: item.address })
          if (found.size >= 8) return [...found.values()]
        }
      if (!page.nextCursor || seen.has(page.nextCursor)) break
      cursor = page.nextCursor
      seen.add(cursor)
    } while (cursor)
  }
  return [...found.values()]
}
