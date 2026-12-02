import { describe, expect, it } from 'vitest'
import { DAILY_FRONT_PAGE } from '@holi/shared'

import { frontPageFor, resolveFrontPage } from '../front-page'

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
