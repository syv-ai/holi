import { describe, expect, it } from 'vitest'
import {
  markRead,
  reconcileUnread,
  unreadAfterPull,
  unreadFolders,
  type PulledCommit,
} from '../src/unread'

const ME = ['ada@syv.ai']
const theirs = (...files: PulledCommit['files']): PulledCommit => ({ author: 'bo@syv.ai', files })
const mine = (...files: PulledCommit['files']): PulledCommit => ({ author: 'Ada@syv.ai', files })

describe('unreadAfterPull', () => {
  it('marks what someone else changed, never what this person did', () => {
    const commits = [
      theirs({ kind: 'changed', path: 'notes/a.md' }),
      mine({ kind: 'changed', path: 'notes/b.md' }),
    ]
    expect(unreadAfterPull([], commits, ME, [])).toEqual(['notes/a.md'])
  })

  it('leaves a file in view read', () => {
    const commits = [theirs({ kind: 'changed', path: 'a.md' })]
    expect(unreadAfterPull([], commits, ME, ['a.md'])).toEqual([])
  })

  it('carries the mark through a rename, whoever made it', () => {
    const commits = [mine({ kind: 'renamed', from: 'a.md', path: 'notes/a.md' })]
    expect(unreadAfterPull(['a.md'], commits, ME, [])).toEqual(['notes/a.md'])
  })

  it('marks a file someone else renamed', () => {
    const commits = [theirs({ kind: 'renamed', from: 'a.md', path: 'b.md' })]
    expect(unreadAfterPull([], commits, ME, [])).toEqual(['b.md'])
  })

  it('drops the mark of a deleted file, even one changed earlier in the pull', () => {
    const commits = [
      theirs({ kind: 'changed', path: 'a.md' }),
      mine({ kind: 'deleted', path: 'a.md' }),
    ]
    expect(unreadAfterPull(['b.md'], commits, ME, [])).toEqual(['b.md'])
  })
})

describe('markRead', () => {
  it('clears what was shown and keeps the rest', () => {
    expect(markRead(['a.md', 'b.md'], ['a.md', 'c.md'])).toEqual(['b.md'])
  })
})

describe('reconcileUnread', () => {
  it('carries marks through local moves and drops local deletions without marking edits', () => {
    expect(
      reconcileUnread(
        ['a.md', 'folder/b.md', 'c.md'],
        [
          { kind: 'renamed', from: 'a.md', path: 'folder/a.md' },
          { kind: 'deleted', path: 'c.md' },
          { kind: 'changed', path: 'folder/b.md' },
        ],
      ),
    ).toEqual(['folder/a.md', 'folder/b.md'])
  })
})

describe('unreadFolders', () => {
  it('rolls an unread file up to every folder above it', () => {
    expect([...unreadFolders(['a/b/c.md', 'a/d.md', 'e.md'])].sort()).toEqual(['a', 'a/b'])
  })
})
