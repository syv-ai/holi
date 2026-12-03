import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { test } from 'vitest'
import {
  createWorkingCopyCommitFixture,
  inspectWorkingCopyCommit,
} from '../scripts/working-copy-commit-fixture.mjs'

test('commit fixture exposes real staged and working-tree inputs with retained content', async () => {
  const parent = await mkdtemp(`${tmpdir()}/holi-commit-fixture-`)
  try {
    const fixture = await createWorkingCopyCommitFixture(parent, 'portable')
    const head = await inspectWorkingCopyCommit(fixture.root)
    assert.match(head.entries, /keep\.md/)
    const status = await import('node:child_process').then(({ execFileSync }) =>
      execFileSync('git', ['-C', fixture.root, 'status', '--porcelain=v2', '-z'], {
        encoding: 'utf8',
      }),
    )
    assert.ok(status.includes('note.md'))
    assert.ok(status.includes('folder/nested.md'))
    assert.ok(status.includes('image.bin'))
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})
