import { describe, expect, it } from 'vitest'
import { APP_METHODS } from '../shared/bridge'

describe('APP_METHODS', () => {
  it('is exactly the shipped set and no more', () => {
    expect([...APP_METHODS]).toEqual([
      'docs.list',
      'docs.read',
      'tasks.list',
      'open',
      'store.get',
      'store.put',
      'store.delete',
      'store.list',
      'vault.recents',
      'docs.render',
      'docs.search',
      'vault.settings',
      'vault.members',
      'vault.history',
      'sync.status',
      'agent.sessions',
      'google.agenda',
      'google.search',
      'tasks.complete',
      'env.get',
      'docs.write',
      'tasks.update',
      'tasks.create',
    ])
  })

  it('has no theme method', () => {
    for (const method of APP_METHODS) expect(method.startsWith('theme')).toBe(false)
  })
})
