import { describe, expect, it } from 'vitest'
import { unreadFolders } from '../src/unread'

describe('unreadFolders', () => {
  it('rolls an unread file up to every folder above it', () => {
    expect([...unreadFolders(['a/b/c.md', 'a/d.md', 'e.md'])].sort()).toEqual(['a', 'a/b'])
  })
})
