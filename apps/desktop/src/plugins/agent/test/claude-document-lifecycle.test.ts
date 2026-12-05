import { mkdtemp, mkdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { existsSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createAgentSessions, type AgentVault } from '../main/host/sessions'
import { isLive, parseListing, summarise, type ClaudeRow } from '../main/claude/listing'
import { terminalCommand, type ClaudeCli } from '../main/claude/cli'
import type { AgentTerminals, OpenArgs } from '../main/host/terminals'

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'holi-claude-document-'))
  const configDir = join(root, 'config')
  await mkdir(join(root, 'notes'))
  await writeFile(join(root, 'notes/A.md'), '# A')
  await writeFile(join(root, 'notes/B.md'), '# B')
  let rows: ClaudeRow[] = []
  let nextId = 0
  let presented = true
  let presentationValid = () => true
  let openError = false
  let onOpen = () => {}
  const starts: Parameters<ClaudeCli['startBg']>[1][] = []
  const listingRow = (id: string): ClaudeRow => ({
    id,
    name: 'Document session',
    sessionId: `${id}-conversation`,
    pid: 12345,
    state: 'blocked',
    status: 'idle',
  })
  const cli: ClaudeCli = {
    list: vi.fn(async () =>
      JSON.stringify(rows.map((row) => ({ ...row, cwd: root, kind: 'background' }))),
    ),
    startBg: vi.fn<ClaudeCli['startBg']>(async (_target, options) => {
      starts.push(options)
      const id = (++nextId).toString(16).padStart(8, '0')
      rows.push(listingRow(id))
      return { ok: true, id }
    }),
    forkBg: vi.fn<ClaudeCli['forkBg']>(async () => {
      const id = (++nextId).toString(16).padStart(8, '0')
      rows.push(listingRow(id))
      return { ok: true, id }
    }),
    stop: vi.fn<ClaudeCli['stop']>(async (_target, id) => {
      rows = rows.map((row) => (row.id === id ? { ...row, pid: undefined, state: 'stopped' } : row))
      return { ok: true }
    }),
    respawn: vi.fn<ClaudeCli['respawn']>(async (_target, id) => {
      rows = rows.map((row) => (row.id === id ? { ...row, pid: 12345, state: 'blocked' } : row))
      return { ok: true }
    }),
    rm: vi.fn<ClaudeCli['rm']>(async (_target, id) => {
      rows = rows.filter((row) => row.id !== id)
      return { ok: true }
    }),
  }
  const opened: OpenArgs[] = []
  const terminals: AgentTerminals = {
    open: (args) => {
      onOpen()
      if (openError) return { ok: false, message: 'Terminal unavailable' }
      opened.push(args)
      return { ok: true, id: `terminal-${opened.length}` }
    },
    claim: () => true,
    discard: vi.fn(async () => true),
    close: async () => {},
    closeAll: async () => {},
    list: () => [],
    launchedFor: () => null,
    listTerminal: () => null,
    attach: async () => '',
    write: () => {},
    resize: () => {},
    setAppearance: () => {},
    paste: () => true,
  }
  const vault: AgentVault = {
    root,
    remote: 'test/vault',
    head: async () => 'head',
    commitNow: async () => null,
    pauseSync: () => () => {},
  }
  const makeHost = () =>
    createAgentSessions({
      provider: {
        id: 'claude',
        notInstalled: 'missing',
        configure: async () => ({ dir: configDir }),
        terminal: (target, options = {}) =>
          terminalCommand(target, options.attach, () => '/test/claude', options.fork),
        capabilities: {
          documentContext: true,
          background: {
            cli,
            isLive,
            parseListing,
            summarise,
            message: async () => {},
            watch: () => () => {},
          },
        },
      },
      terminals,
      binDir: () => null,
      emit: () => {},
      alive: () => false,
      log: () => {},
    })
  const host = makeHost()
  await host.ensure(vault)
  const lease = () => presented && presentationValid()
  return {
    root,
    configDir,
    host,
    cli,
    starts,
    opened,
    terminals,
    makeHost,
    vault,
    lease,
    hide: () => {
      presented = false
    },
    setLease: (valid: () => boolean) => {
      presentationValid = valid
    },
    failOpen: () => {
      openError = true
    },
    onOpen: (callback: () => void) => {
      onOpen = callback
    },
    addNative: (id: string) => {
      rows.push(listingRow(id))
    },
    cleanup: async () => {
      await host.leave()
      await rm(root, { recursive: true, force: true })
    },
  }
}

function success<T extends { ok: boolean; message?: string }>(
  result: T,
): asserts result is T & { ok: true } {
  if (!result.ok) throw new Error(result.message ?? 'Expected success')
}

describe('Claude document session lifecycle', () => {
  it('keeps promptless sessions through teardown, native History, restart and duplicate with the original document', async () => {
    const f = await fixture()
    try {
      const started = await f.host.start(
        { documentPath: 'notes/A.md', appendSystemPrompt: 'Caller rules' },
        f.lease,
      )
      success(started)
      expect(f.starts[0]?.prompt).toBeUndefined()
      expect(f.starts[0]?.appendSystemPrompt).toContain('Caller rules')
      expect(f.starts[0]?.appendSystemPrompt).toContain('notes/A.md')
      expect(f.host.sessions()).toEqual([
        expect.objectContaining({ id: started.sessionId, documentPath: 'notes/A.md' }),
      ])
      await f.host.leave()
      expect(f.cli.rm).not.toHaveBeenCalled()
      const reopened = f.makeHost()
      await reopened.ensure(f.vault)
      expect(reopened.past()).toEqual([
        expect.objectContaining({ id: started.sessionId, documentPath: 'notes/A.md' }),
      ])
      reopened.setFocus({ focusedPath: 'notes/B.md', openPaths: ['notes/B.md'] })
      success(await reopened.respawn(started.sessionId, f.lease))
      expect(reopened.sessions()[0]?.documentPath).toBe('notes/A.md')
      const copy = await reopened.duplicate(started.sessionId, {}, f.lease)
      success(copy)
      expect(reopened.sessions().find((row) => row.id === copy.sessionId)?.documentPath).toBe(
        'notes/A.md',
      )
      expect(f.cli.forkBg).toHaveBeenLastCalledWith(
        expect.objectContaining({ root: f.root }),
        `${started.sessionId}-conversation`,
        expect.any(String),
      )
      await reopened.leave()
      expect(f.cli.rm).not.toHaveBeenCalled()
    } finally {
      await f.cleanup()
    }
  })

  it.each(['missing', 'symlink', 'directory'] as const)(
    'refuses restart, reopen and copies when the original document is %s',
    async (kind) => {
      const f = await fixture()
      try {
        const started = await f.host.start({ documentPath: 'notes/A.md' }, f.lease)
        success(started)
        await rm(join(f.root, 'notes/A.md'))
        if (kind === 'symlink')
          await symlink(join(f.root, 'notes/B.md'), join(f.root, 'notes/A.md'))
        if (kind === 'directory') await mkdir(join(f.root, 'notes/A.md'))
        const terminalCount = f.opened.length
        expect((await f.host.respawn(started.sessionId, f.lease)).ok).toBe(false)
        expect((await f.host.open({ attach: started.sessionId }, f.lease)).ok).toBe(false)
        expect((await f.host.duplicate(started.sessionId, {}, f.lease)).ok).toBe(false)
        expect((await f.host.open({ fork: `${started.sessionId}-conversation` }, f.lease)).ok).toBe(
          false,
        )
        expect(f.cli.respawn).not.toHaveBeenCalled()
        expect(f.cli.forkBg).not.toHaveBeenCalled()
        expect(f.opened).toHaveLength(terminalCount)
        expect(f.host.sessions()[0]).not.toHaveProperty('documentPath')
      } finally {
        await f.cleanup()
      }
    },
  )

  it('forks an associated conversation through its original source and leaves legacy native sessions alone', async () => {
    const f = await fixture()
    try {
      f.addNative('abcdef12')
      await f.host.refresh()
      expect(f.host.sessions()[0]).not.toHaveProperty('documentPath')
      success(await f.host.open({ attach: 'abcdef12' }, f.lease))
      const source = await f.host.start({ documentPath: 'notes/A.md' }, f.lease)
      success(source)
      success(await f.host.open({ fork: `${source.sessionId}-conversation` }, f.lease))
      expect(f.host.sessions().filter((row) => row.documentPath === 'notes/A.md')).toHaveLength(2)
      const copied = f.host
        .sessions()
        .find((row) => row.documentPath === 'notes/A.md' && row.id !== source.sessionId)
      expect(f.opened.at(-1)?.command?.args).toEqual(['attach', copied!.id])
      // Holi metadata never invents a row missing from Claude's listing.
      await f.cli.rm({ root: f.root, configDir: f.configDir, binDir: null }, source.sessionId)
      await f.host.refresh()
      expect(f.host.sessions().some((row) => row.id === source.sessionId)).toBe(false)
    } finally {
      await f.cleanup()
    }
  })

  it.each([
    'terminal failure',
    'presentation revoked',
    'presentation revoked after persistence',
  ] as const)('does not publish an association after %s', async (failure) => {
    const f = await fixture()
    try {
      if (failure === 'terminal failure') f.failOpen()
      else if (failure === 'presentation revoked') f.onOpen(f.hide)
      else f.setLease(() => !existsSync(join(f.configDir, 'holi-document-associations.json')))
      expect((await f.host.start({ documentPath: 'notes/A.md' }, f.lease)).ok).toBe(false)
      expect(f.cli.stop).toHaveBeenCalledWith(expect.anything(), '00000001')
      expect(
        [...f.host.sessions(), ...f.host.past()].every((row) => row.documentPath === undefined),
      ).toBe(true)
      const stored = await readFile(
        join(f.configDir, 'holi-document-associations.json'),
        'utf8',
      ).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
        return '{}'
      })
      expect(JSON.parse(stored)).toEqual({})
    } finally {
      await f.cleanup()
    }
  })

  it.each(['start', 'duplicate'] as const)(
    'rejects a queued %s whose source disappears before admission',
    async (action) => {
      const f = await fixture()
      let release!: () => void
      const blocked = new Promise<void>((resolve) => {
        release = resolve
      })
      let entered!: () => void
      const entering = new Promise<void>((resolve) => {
        entered = resolve
      })
      try {
        const source = await f.host.start({ documentPath: 'notes/A.md' }, f.lease)
        success(source)
        const nativeStart = vi.mocked(f.cli.startBg).getMockImplementation()!
        vi.mocked(f.cli.startBg).mockImplementationOnce(async (...args) => {
          entered()
          await blocked
          return nativeStart(...args)
        })
        const first = f.host.start({ documentPath: 'notes/B.md' }, f.lease)
        await entering
        let queued!: () => void
        const waiting = new Promise<void>((resolve) => {
          queued = resolve
        })
        let checks = 0
        const lease = () => {
          if (++checks === 2) queued()
          return true
        }
        const second =
          action === 'start'
            ? f.host.start({ documentPath: 'notes/A.md' }, lease)
            : f.host.duplicate(source.sessionId, {}, lease)
        await waiting
        await rm(join(f.root, 'notes/A.md'))
        release()
        success(await first)
        expect((await second).ok).toBe(false)
        expect(f.cli.startBg).toHaveBeenCalledTimes(2)
        expect(f.cli.forkBg).not.toHaveBeenCalled()
        expect(f.host.sessions()).toHaveLength(2)
      } finally {
        release()
        await f.cleanup()
      }
    },
  )

  it.each([
    'native launch',
    'native commit',
    'association persistence',
    'listing publication',
  ] as const)(
    'discards the exact created run if the document is replaced during %s',
    async (stage) => {
      const f = await fixture()
      const file = join(f.root, 'notes/A.md')
      const replace = async () => {
        // Rename retains the old inode so a regular replacement cannot reuse it.
        await rename(file, `${file}.old`)
        await writeFile(file, '# replacement')
      }
      try {
        const nativeStart = vi.mocked(f.cli.startBg).getMockImplementation()!
        const revoke = vi.fn(async () => {})
        if (stage === 'native launch' || stage === 'native commit')
          vi.mocked(f.cli.startBg).mockImplementationOnce(async (...args) => {
            const receipt = await nativeStart(...args)
            if (stage === 'native launch') await replace()
            return {
              ...receipt,
              lease: {
                commit: async () => {
                  if (stage === 'native commit') await replace()
                },
                revoke,
              },
            }
          })
        if (stage === 'association persistence')
          f.setLease(() => {
            if (
              existsSync(join(f.configDir, 'holi-document-associations.json')) &&
              existsSync(file)
            )
              unlinkSync(file)
            return true
          })
        if (stage === 'listing publication') {
          const list = vi.mocked(f.cli.list).getMockImplementation()!
          vi.mocked(f.cli.list).mockImplementationOnce(async (...args) => {
            await replace()
            return list(...args)
          })
        }
        const published: string[] = []
        f.host.onSessions((rows) => {
          published.push(...rows.map((row) => row.id))
        })
        expect((await f.host.start({ documentPath: 'notes/A.md' }, f.lease)).ok).toBe(false)
        expect(published).not.toContain('00000001')
        expect(f.host.sessions()).toEqual([])
        if (stage === 'native launch') expect(revoke).toHaveBeenCalledOnce()
        else expect(f.cli.stop).toHaveBeenCalledWith(expect.anything(), '00000001')
        if (stage === 'association persistence' || stage === 'listing publication')
          expect(f.terminals.discard).toHaveBeenCalledOnce()
        const stored = await readFile(
          join(f.configDir, 'holi-document-associations.json'),
          'utf8',
        ).catch(() => '{}')
        expect(JSON.parse(stored)).toEqual({})
      } finally {
        await f.cleanup()
      }
    },
  )

  it('serializes concurrent launches and durably associates each exact receipt', async () => {
    const f = await fixture()
    try {
      const results = await Promise.all([
        f.host.start({ documentPath: 'notes/A.md' }, f.lease),
        f.host.start({ documentPath: 'notes/B.md' }, f.lease),
      ])
      for (const result of results) success(result)
      expect(f.host.sessions()).toEqual([
        expect.objectContaining({ id: '00000001', documentPath: 'notes/A.md' }),
        expect.objectContaining({ id: '00000002', documentPath: 'notes/B.md' }),
      ])
      const reopened = f.makeHost()
      await reopened.ensure(f.vault)
      expect(reopened.sessions()).toEqual(f.host.sessions())
      await reopened.leave()
    } finally {
      await f.cleanup()
    }
  })

  it('keeps start failures and association persistence failures out of document metadata', async () => {
    const f = await fixture()
    try {
      vi.mocked(f.cli.startBg).mockRejectedValueOnce(new Error('Native launch failed'))
      await expect(f.host.start({ documentPath: 'notes/A.md' }, f.lease)).rejects.toThrow(
        'Native launch failed',
      )
      expect(f.host.sessions()).toEqual([])
      // A broken metadata store must stop the new run, not publish it as document-focused.
      await mkdir(f.configDir)
      await mkdir(join(f.configDir, 'holi-document-associations.json'))
      expect((await f.host.start({ documentPath: 'notes/A.md' }, f.lease)).ok).toBe(false)
      expect(f.cli.stop).toHaveBeenCalledWith(expect.anything(), '00000001')
      expect(f.host.past().every((row) => row.documentPath === undefined)).toBe(true)
    } finally {
      await f.cleanup()
    }
  })

  it('does not decorate or stop another native session when a launch reports its id', async () => {
    const f = await fixture()
    try {
      f.addNative('00000001')
      await f.host.refresh()
      const revoke = vi.fn(async () => {})
      vi.mocked(f.cli.startBg).mockResolvedValueOnce({
        ok: true,
        id: '00000001',
        lease: { commit: async () => {}, revoke },
      })
      const result = await f.host.start({ documentPath: 'notes/A.md' }, f.lease)
      expect(result.ok).toBe(false)
      expect(f.cli.stop).not.toHaveBeenCalled()
      expect(revoke).toHaveBeenCalledOnce()
      expect(f.host.sessions()[0]).not.toHaveProperty('documentPath')
    } finally {
      await f.cleanup()
    }
  })
})
