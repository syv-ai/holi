import { describe, expect, it } from 'vitest'
import { authorizeMobileGitTree, mobileGitPathPolicy } from '../src/mobile-git-path-policy'

describe('mobile Git path authorization', () => {
  it('includes ordinary paths while preserving legitimate Git spelling', () => {
    expect(mobileGitPathPolicy('notes/roadmap..old.md')).toBe(1)
    expect(mobileGitPathPolicy('Nøter/æøå.md')).toBe(1)
    expect(authorizeMobileGitTree([{ path: 'Nøter/æøå.md', kind: 'file' }])).toEqual([
      'Nøter/æøå.md',
    ])
  })

  it('distinguishes malformed paths from protected paths at any depth', () => {
    expect(mobileGitPathPolicy('notes//draft.md')).toBe(-1)
    expect(mobileGitPathPolicy('../draft.md')).toBe(-1)
    for (const path of [
      'notes/.env.production',
      'notes/Private.local.app/file.md',
      'a/.GIT/config',
      'nested/.holi-storage-cache/item',
    ]) {
      expect(mobileGitPathPolicy(path)).toBe(0)
      expect(() => authorizeMobileGitTree([{ path, kind: 'file' }])).toThrow()
    }
  })

  it('rejects filesystem aliases, file-directory conflicts and unsupported entry kinds', () => {
    for (const entries of [
      [
        { path: 'Notes/a.md', kind: 'file' },
        { path: 'notes/b.md', kind: 'file' },
      ],
      [
        { path: 'café/a.md', kind: 'file' },
        { path: 'cafe\u0301/b.md', kind: 'file' },
      ],
      [
        { path: 'parent', kind: 'file' },
        { path: 'parent/child.md', kind: 'file' },
      ],
      [{ path: 'link', kind: 'symlink' }],
    ]) {
      expect(() => authorizeMobileGitTree(entries)).toThrow()
    }
  })

  it('allows file-to-directory replacement when trees are authorized separately', () => {
    expect(authorizeMobileGitTree([{ path: 'parent', kind: 'file' }])).toEqual(['parent'])
    expect(authorizeMobileGitTree([{ path: 'parent/child.md', kind: 'file' }])).toEqual([
      'parent/child.md',
    ])
  })
})
