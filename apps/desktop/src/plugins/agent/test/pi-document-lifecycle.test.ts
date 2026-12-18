import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { piProvider } from '../main/pi'
import { withPreset } from '../main/harness/registry'
import { createPtySessions, parsePastFile } from '../main/host/pty-sessions'
import type { Harness } from '../main/harness/record'
import type { OpenArgs } from '../main/host/terminals'
import type { SessionSummary } from '../main/claude/listing'
import { SCRATCHPAD_GUIDANCE } from '../shared/scratchpad-guidance'

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'holi-pi-document-'))
  await mkdir(join(root, 'notes'))
  await writeFile(join(root, 'notes/A.md'), '# A')
  await writeFile(join(root, 'notes/B.md'), '# B')
  await writeFile(join(root, 'role.md'), 'Native preset file supplement')
  const piDir = join(root, 'pi-agent')
  const sessionDir = join(root, 'native-sessions')
  await mkdir(sessionDir)
  let persisted: unknown = {}
  const opened: OpenArgs[] = []
  const active = new Map<string, OpenArgs>()
  const provider = withPreset(
    piProvider({ resolveBin: () => '/test/pi', env: () => ({ PI_CODING_AGENT_DIR: piDir }) }),
    () =>
      ({
        id: 'pi',
        label: 'Pi',
        command: {
          bin: 'pi',
          args: [
            '--session-dir',
            sessionDir,
            '--append-system-prompt',
            'role.md',
            '--append-system-prompt',
            'Native literal supplement',
          ],
        },
        env: {},
      }) as Harness,
  )
  const makeHost = () =>
    createPtySessions({
      vault: { remote: 'test/vault', root },
      providers: () => [provider],
      binDir: () => null,
      bracket: () => undefined,
      onChange: () => {},
      past: {
        read: async () => parsePastFile(persisted)['test/vault'] ?? [],
        write: async (rows: SessionSummary[]) => {
          persisted = JSON.parse(JSON.stringify({ 'test/vault': rows }))
        },
      },
      terminals: {
        open: (args) => {
          opened.push(args)
          const id = `terminal-${opened.length}`
          active.set(id, args)
          return { ok: true, id }
        },
        close: async (id) => {
          const args = active.get(id)
          active.delete(id)
          await args?.onExit?.()
          args?.onRetired?.()
        },
        paste: () => true,
        list: () => [],
        claim: () => true,
        discard: async () => true,
      },
    })
  return {
    root,
    opened,
    makeHost,
    persistHistory: async (host: ReturnType<typeof makeHost>, sessionId: string) => {
      const conversationId = host.sessions().find((row) => row.id === sessionId)?.conversationId
      if (!conversationId) throw new Error('Pi did not assign a native conversation id')
      await writeFile(
        join(sessionDir, `${conversationId}.jsonl`),
        `${JSON.stringify({ type: 'session', id: conversationId, cwd: root, timestamp: '2026-12-18T00:00:00.000Z' })}\n`,
      )
    },
  }
}

describe('Pi document lifecycle', () => {
  it('carries effective document, scratchpad and native preset supplements across launch and History reopen', async () => {
    const f = await fixture()
    const first = f.makeHost()
    let second: ReturnType<typeof f.makeHost> | undefined
    try {
      const started = await first.start('pi', { documentPath: 'notes/A.md' }, () => true)
      if (!started.ok) throw new Error(started.message)
      await f.persistHistory(first, started.sessionId)
      const verify = (args: string[]) => {
        const supplements = args.filter(
          (_arg, index) => args[index - 1] === '--append-system-prompt',
        )
        expect(supplements).toContain('role.md')
        expect(supplements).toContain('Native literal supplement')
        expect(supplements.join('\n')).toContain(SCRATCHPAD_GUIDANCE)
        expect(supplements.join('\n')).toContain('notes/A.md')
        expect(supplements.join('\n')).not.toContain('notes/B.md')
        expect(args).not.toContain('--')
      }
      verify(f.opened[0]!.command!.args)
      const copied = await first.duplicate(started.sessionId, {}, () => true)
      if (!copied.ok) throw new Error(copied.message)
      verify(f.opened[1]!.command!.args)
      expect(f.opened[1]!.command!.args).toContain('--fork')
      expect(first.sessions().find((row) => row.id === copied.sessionId)?.documentPath).toBe(
        'notes/A.md',
      )
      await first.stop(started.sessionId)
      expect((await first.past())[0]).toMatchObject({ provider: 'pi', documentPath: 'notes/A.md' })
      second = f.makeHost()
      const reopened = await second.reopen(started.sessionId, {}, () => true)
      if (!reopened.ok) throw new Error(reopened.message)
      expect(reopened.sessionId).toBe(started.sessionId)
      verify(f.opened[2]!.command!.args)
      expect(f.opened[2]!.command!.args).toContain('--session-id')
      expect(second.sessions()[0]?.documentPath).toBe('notes/A.md')
    } finally {
      await first.leave()
      await second?.leave()
      await rm(f.root, { recursive: true, force: true })
    }
  })

  it.each(['missing', 'symlink', 'directory'] as const)(
    'refuses History reopen when the original document is %s',
    async (kind) => {
      const f = await fixture()
      const host = f.makeHost()
      try {
        const started = await host.start('pi', { documentPath: 'notes/A.md' }, () => true)
        if (!started.ok) throw new Error(started.message)
        await f.persistHistory(host, started.sessionId)
        await rm(join(f.root, 'notes/A.md'))
        if (kind === 'symlink')
          await symlink(join(f.root, 'notes/B.md'), join(f.root, 'notes/A.md'))
        if (kind === 'directory') await mkdir(join(f.root, 'notes/A.md'))
        expect((await host.duplicate(started.sessionId, {}, () => true)).ok).toBe(false)
        await host.stop(started.sessionId)
        expect((await host.reopen(started.sessionId, {}, () => true)).ok).toBe(false)
        expect(f.opened).toHaveLength(1)
        expect((await host.past())[0]?.documentPath).toBe('notes/A.md')
      } finally {
        await host.leave()
        await rm(f.root, { recursive: true, force: true })
      }
    },
  )
})
