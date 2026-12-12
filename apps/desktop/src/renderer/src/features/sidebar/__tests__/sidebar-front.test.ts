import { describe, expect, it } from 'vitest'
import { FILES, SETTINGS, sidebarFront, slideFrom } from '../sidebar-front'

const apps = [
  { id: 'mail', sidebar: 'own' as const },
  { id: 'calendar', sidebar: 'own' as const },
  { id: 'meetings', sidebar: 'collapsed' as const },
  { id: 'notes' },
]

describe('sidebarFront', () => {
  it('gives a note, the board and a new tab the files', () => {
    expect(sidebarFront({ kind: 'doc', path: 'a.md' }, apps)).toEqual({
      id: FILES,
      collapse: false,
    })
    expect(sidebarFront({ kind: 'board' }, apps)).toEqual({ id: FILES, collapse: false })
    expect(sidebarFront(null, apps)).toEqual({ id: FILES, collapse: false })
  })

  it('gives an app that draws its own sidebar that sidebar', () => {
    expect(sidebarFront({ kind: 'app', id: 'mail' }, apps)).toEqual({ id: 'mail', collapse: false })
  })

  it('folds the sidebar for an app that asks for it, and keeps the files beside one that says nothing', () => {
    expect(sidebarFront({ kind: 'app', id: 'meetings' }, apps)).toEqual({
      id: FILES,
      collapse: true,
    })
    expect(sidebarFront({ kind: 'app', id: 'notes' }, apps)).toEqual({ id: FILES, collapse: false })
  })

  it('gives the apps launcher and an open vault app the apps list', () => {
    expect(sidebarFront({ kind: 'apps' }, apps)).toEqual({ id: 'apps', collapse: false })
    expect(sidebarFront({ kind: 'vault-app', path: 'x.app' }, apps)).toEqual({
      id: 'apps',
      collapse: false,
    })
  })
})

describe('sidebarFront for Settings', () => {
  it('gives Settings its pages', () => {
    expect(sidebarFront({ kind: 'settings' }, apps)).toEqual({ id: SETTINGS, collapse: false })
  })
})

describe('slideFrom', () => {
  const order = ['front-page', 'board', 'apps', 'mail', 'calendar', 'meetings']

  it('comes in from below going down the rail, from above going up', () => {
    expect(slideFrom(FILES, 'mail', order)).toBe('below')
    expect(slideFrom('calendar', 'mail', order)).toBe('above')
    expect(slideFrom('mail', FILES, order)).toBe('above')
  })

  it('comes in from below when either end is not on the rail', () => {
    expect(slideFrom('elsewhere', 'mail', order)).toBe('below')
  })
})
