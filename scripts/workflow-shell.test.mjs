import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { readdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import test from 'node:test'

test('workflow and composite-action run blocks have valid bash syntax', () => {
  const workflows = readdirSync(new URL('../.github/workflows/', import.meta.url))
    .filter((name) => name.endsWith('.yml'))
    .map((name) => readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), 'utf8'))
  const blocks = workflows.flatMap((workflow) => {
    const jobs = workflow.split(/\n  [a-z0-9-]+:\n/).slice(1)
    return jobs.flatMap((job) => {
      if (/^    runs-on: windows-/m.test(job) && !/^      shell: bash\s*$/m.test(job)) return []
      return [...job.matchAll(/^        run: \|\n((?:          .*\n|\n)+)/gm)].map((match) =>
        match[1]
          .split('\n')
          .map((line) => line.replace(/^ {10}/, ''))
          .join('\n'),
      )
    })
  })
  assert.ok(blocks.length > 0, 'expected multiline workflow run blocks')
  const actionFiles = readdirSync(new URL('../.github/actions/', import.meta.url), {
    recursive: true,
    withFileTypes: true,
  })
  const actionBlocks = actionFiles
    .filter((entry) => entry.isFile() && entry.name === 'action.yml')
    .flatMap((entry) => {
      const source = readFileSync(join(entry.parentPath, entry.name), 'utf8')
      return [...source.matchAll(/^      run: \|\n((?:        .*\n|\n)+)/gm)].map((match) =>
        match[1]
          .split('\n')
          .map((line) => line.replace(/^ {8}/, ''))
          .join('\n'),
      )
    })
  assert.ok(actionBlocks.length > 0, 'expected multiline composite action run blocks')
  for (const [index, script] of [...blocks, ...actionBlocks].entries()) {
    const result = spawnSync('bash', ['-n'], { input: script, encoding: 'utf8' })
    assert.equal(result.status, 0, `run block ${index + 1}: ${result.stderr}`)
  }
})
