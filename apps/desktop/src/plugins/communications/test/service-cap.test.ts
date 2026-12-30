import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  contactSuggestions,
  execute as executeProvider,
  ProviderExecutionError,
} from '../renderer/service-cap'

const { execute } = vi.hoisted(() => ({ execute: vi.fn() }))

vi.mock('@/plugin-api', () => ({
  capClient: () => ({
    execute: (...args: unknown[]) =>
      execute(...args).then((value: unknown) =>
        value && typeof value === 'object' && 'ok' in value ? value : { ok: true, value },
      ),
  }),
  toast: { success: vi.fn(), error: vi.fn() },
}))

const contacts = {
  kind: 'contacts' as const,
  provider: 'dav',
  account: 'account-a',
  operations: ['addressBooks', 'contacts'] as const,
}

const deferred = <T>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

afterEach(() => execute.mockReset())

describe('communications execution', () => {
  it('preserves the provider failure code and retry timing for recovery UI', async () => {
    execute.mockResolvedValueOnce({
      ok: false,
      error: { code: 'rate-limited', message: 'Throttled', retryAfterMs: 1200 },
    })

    await expect(
      executeProvider('vault', contacts, 'contacts', { addressBookId: 'book' }),
    ).rejects.toMatchObject({
      error: { code: 'rate-limited', message: 'Throttled', retryAfterMs: 1200 },
    } satisfies Partial<ProviderExecutionError>)
  })
})

describe('contactSuggestions', () => {
  it('uses the account-scoped suggestion operation without listing address books', async () => {
    const suggestions = [{ name: 'Ada', address: 'ada@example.test' }]
    execute.mockResolvedValueOnce(suggestions)

    await expect(
      contactSuggestions(
        'vault',
        {
          ...contacts,
          operations: ['suggestions'] as const,
        },
        '  İpek  ',
      ),
    ).resolves.toEqual(suggestions)
    expect(execute).toHaveBeenCalledTimes(1)
    expect(execute).toHaveBeenCalledWith('vault', {
      kind: 'contacts',
      provider: 'dav',
      account: 'account-a',
      operation: 'suggestions',
      request: { query: 'İpek' },
    })
  })

  it('does not request another address book after cancellation while listing books', async () => {
    const books = deferred<string[]>()
    execute.mockReturnValueOnce(books.promise)
    const controller = new AbortController()
    const pending = contactSuggestions('vault', contacts, 'ada', controller.signal)

    controller.abort()
    books.resolve(['book-a'])

    expect(await pending).toEqual([])
    expect(execute).toHaveBeenCalledTimes(1)
  })

  it('does not request another page after cancellation while a page is in flight', async () => {
    const page = deferred<{ items: []; nextCursor: string }>()
    execute.mockResolvedValueOnce(['book-a', 'book-b']).mockReturnValueOnce(page.promise)
    const controller = new AbortController()
    const pending = contactSuggestions('vault', contacts, 'ada', controller.signal)

    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(2))
    controller.abort()
    page.resolve({ items: [], nextCursor: 'next' })

    expect(await pending).toEqual([])
    expect(execute).toHaveBeenCalledTimes(2)
  })
})
