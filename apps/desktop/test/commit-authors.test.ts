import { describe, expect, it, vi } from 'vitest'

import { createCommitAuthors } from '../src/main/github/commit-authors'

describe('commit authors', () => {
  it('resolves co-authors by email rather than borrowing the commit author account', async () => {
    const fetch = vi.fn().mockResolvedValue([
      {
        sha: 'commit-sha',
        email: 'ada@example.com',
        login: 'ada',
        avatarUrl: 'https://example.com/ada.png',
      },
      {
        sha: 'another-commit',
        email: 'bo@example.com',
        login: 'bo',
        avatarUrl: 'https://example.com/bo.png',
      },
    ])
    const authors = createCommitAuthors(fetch)

    await authors.learn('owner/repo', [{ sha: 'commit-sha', email: 'ada@example.com' }])

    expect(authors.identify('owner/repo', 'commit-sha', 'ada@example.com')).toEqual({
      login: 'ada',
      avatarUrl: 'https://example.com/ada.png',
    })
    expect(authors.identify('owner/repo', 'commit-sha', 'bo@example.com')).toEqual({
      login: 'bo',
      avatarUrl: 'https://example.com/bo.png',
    })
  })
})
