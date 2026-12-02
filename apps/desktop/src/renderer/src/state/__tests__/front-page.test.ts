import { describe, expect, it } from 'vitest'
import { createStore } from 'jotai'
import { DAILY_FRONT_PAGE, emptyVaultSnapshot } from '@holi/shared'

import { frontPageCandidateAtom, frontPageFor, resolveFrontPage } from '../front-page'
import { coreContributionAtom } from '@/state/plugins'
import { snapshotAtom } from '../vaults'
import { tabForPath, tabKey } from '../tab-descriptor'

const there = new Set(['Notes/Plan.md', 'Home.md', DAILY_FRONT_PAGE])
const opens = (value: string) => there.has(value)

describe('resolveFrontPage', () => {
  it('takes yours over the vault’s', () => {
    expect(resolveFrontPage({ vault: 'Home.md', user: 'Notes/Plan.md' }, opens)).toBe(
      'Notes/Plan.md',
    )
  })

  it('takes the vault’s when you have none', () => {
    expect(resolveFrontPage({ vault: 'Home.md', user: null }, opens)).toBe('Home.md')
  })

  it('is the New tab with neither', () => {
    expect(resolveFrontPage({ vault: null, user: null }, opens)).toBeNull()
  })

  it('passes over a file that is gone, to the vault’s and then to the New tab', () => {
    expect(resolveFrontPage({ vault: 'Home.md', user: 'Gone.md' }, opens)).toBe('Home.md')
    expect(resolveFrontPage({ vault: 'Gone.md', user: 'Also gone.md' }, opens)).toBeNull()
  })
})

describe('front-page availability', () => {
  it('accepts files owned by claims, including ones the claim could not parse', () => {
    const store = createStore()
    store.set(snapshotAtom, {
      ...emptyVaultSnapshot(),
      claimed: {
        tasks: {
          items: [{ path: 'Tasks/Today.md' }],
          broken: [{ path: 'Tasks/Broken.md', error: 'Invalid task metadata' }],
        },
        links: { items: [{ path: 'Links/Read.md' }], broken: [] },
      },
    })
    const candidate = store.get(frontPageCandidateAtom)

    expect(candidate(tabKey(tabForPath('Tasks/Today.md')))).toBe('Tasks/Today.md')
    expect(candidate(tabKey(tabForPath('Tasks/Broken.md')))).toBe('Tasks/Broken.md')
    expect(candidate(tabKey(tabForPath('Links/Read.md')))).toBe('Links/Read.md')
  })

  it('does not treat an app bundle directory as a document when its surface is off', () => {
    const store = createStore()
    store.set(snapshotAtom, {
      ...emptyVaultSnapshot(),
      dirs: ['Budget.app'],
      files: [{ path: 'Budget.app/index.html', updatedAt: '2026-01-01T00:00:00Z' }],
    })
    store.set(coreContributionAtom, {
      claims: [
        {
          match: (path: string) => path === 'Budget.app' || path.startsWith('Budget.app/'),
          folder: { surface: 'app', entry: 'index.html' },
        },
      ],
      surfaces: [],
      rail: [],
    })

    expect(store.get(frontPageCandidateAtom)(tabKey(tabForPath('Budget.app')))).toBeNull()
  })
})

describe('frontPageFor', () => {
  it('keeps a file by its path and a view by its key, and refuses the rest', () => {
    expect(frontPageFor('Notes/Plan.md')).toBe('Notes/Plan.md')
    expect(frontPageFor('holi:surface:deck:Talks/Q3.deck')).toBe('Talks/Q3.deck')
    expect(frontPageFor('holi:board')).toBe('holi:board')
    expect(frontPageFor('holi:app:calendar')).toBe('holi:app:calendar')
    expect(frontPageFor('holi:settings')).toBeNull()
    expect(frontPageFor('holi:new:2')).toBeNull()
    expect(frontPageFor('holi:session:claude:abc')).toBeNull()
  })
})
