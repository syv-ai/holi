import { describe, expect, it, vi } from 'vitest'
import { protonContactSuggestions } from '../main/contacts-search'

describe('Proton contact suggestions', () => {
  it('uses only a bounded first keyword page and returns distinct valid addresses', async () => {
    const run = vi.fn(async () => ({
      contacts: [
        {
          name: 'Same Name',
          email: 'Main@example.test',
          emails: ['work:Work@example.test', 'MAIN@example.test', 'not-an-address'],
          phone: 'unrelated field',
        },
        { name: 'Same Name', email: 'other@example.test', emails: [] },
      ],
      total: 999,
      has_more: true,
    }))
    const controller = new AbortController()
    const result = await protonContactSuggestions(run)({ query: '  main  ' }, controller.signal)

    expect(run).toHaveBeenCalledWith(
      ['list', '--keyword=main', '--page', '0', '--limit', '50'],
      controller.signal,
    )
    expect(result).toEqual({
      ok: true,
      value: [
        { name: 'Same Name', address: 'Main@example.test' },
        { name: 'Same Name', address: 'Work@example.test' },
        { name: 'Same Name', address: 'other@example.test' },
      ],
    })
  })

  it('rejects empty or oversized keywords without calling Proton', async () => {
    const run = vi.fn()
    const search = protonContactSuggestions(run)
    const signal = new AbortController().signal

    await expect(search({ query: '  ' }, signal)).resolves.toMatchObject({ ok: false })
    await expect(search({ query: 'x'.repeat(121) }, signal)).resolves.toMatchObject({ ok: false })
    expect(run).not.toHaveBeenCalled()
  })

  it('discards a response after cancellation', async () => {
    const controller = new AbortController()
    const run = vi.fn(async () => {
      controller.abort()
      return { contacts: [{ name: 'Ada', email: 'ada@example.test' }] }
    })

    await expect(
      protonContactSuggestions(run)({ query: 'ada' }, controller.signal),
    ).resolves.toMatchObject({ ok: false })
  })
})
