import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HOOK = fileURLToPath(
  new URL('../main/claude/vault/shipped/.claude/hooks/memory-index-guard.mjs', import.meta.url),
)
const ROOT = '/vaults/o/r'

function runHook(payload: unknown): Promise<{ stdout: string; code: number | null }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [HOOK], {
      env: { PATH: process.env.PATH ?? '', CLAUDE_PROJECT_DIR: ROOT },
    })
    let stdout = ''
    child.stdout.on('data', (d: Buffer) => (stdout += d.toString('utf8')))
    child.on('error', reject)
    child.on('close', (code) => resolve({ stdout, code }))
    child.stdin.end(JSON.stringify(payload))
  })
}

describe('memory-index-guard', () => {
  it.each(['Write', 'Edit', 'MultiEdit'])('denies a %s to .holi/memory/index.md', async (tool) => {
    const run = await runHook({
      tool_name: tool,
      tool_input: { file_path: join(ROOT, '.holi/memory/index.md') },
    })
    expect(run.code).toBe(0)
    const out = JSON.parse(run.stdout).hookSpecificOutput
    expect(out.permissionDecision).toBe('deny')
    expect(out.permissionDecisionReason).toMatch(/generated/)
  })

  it('says nothing about any other file, memories included', async () => {
    for (const rel of ['.holi/memory/people.md', 'notes/memory/index.md', 'index.md']) {
      const run = await runHook({ tool_name: 'Write', tool_input: { file_path: join(ROOT, rel) } })
      expect(run).toEqual({ stdout: '', code: 0 })
    }
  })

  it('says nothing when the payload is not a file write', async () => {
    expect(await runHook({ tool_name: 'Write', tool_input: {} })).toEqual({ stdout: '', code: 0 })
  })
})
