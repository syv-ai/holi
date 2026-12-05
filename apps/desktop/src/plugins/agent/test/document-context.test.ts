import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { reconcileCodexSessionStart } from '../main/codex/hook-config'
import { parsePastFile, createPtySessions } from '../main/host/pty-sessions'
import { documentContextFor, parseDocumentPath } from '../main/host/document-context'
import type { AgentProvider } from '../main/provider'
import type { SessionSummary } from '../main/claude/listing'
import type { OpenArgs } from '../main/host/terminals'

describe('document context', () => {
  it('accepts only canonical safe markdown paths and existing regular files', async () => {
    const root = await mkdtemp(join(tmpdir(), 'holi-document-context-path-'))
    try {
      await mkdir(join(root, 'notes'), { recursive: true })
      await writeFile(join(root, 'notes', 'Plan.md'), '# Plan')
      expect(parseDocumentPath('notes/Plan.md')).toBe('notes/Plan.md')
      for (const unsafe of ['../Plan.md', 'notes/../Plan.md', '.pi/state.md', 'USER.local.md']) {
        expect(parseDocumentPath(unsafe)).toBeNull()
        expect(documentContextFor(root, unsafe)).toBeNull()
      }
      expect(documentContextFor(root, 'notes/missing.md')).toBeNull()
      expect(documentContextFor(root, 'notes/Plan.md')?.appendSystemPrompt).toContain(
        'notes/Plan.md',
      )
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('Codex document context history', () => {
  it.each(['command', 'commandWindows'] as const)(
    'migrates the legacy %s default in place while preserving user config',
    async (platformCommand) => {
      const root = await mkdtemp(join(tmpdir(), 'holi-codex-hook-migration-'))
      const fresh = await mkdtemp(join(tmpdir(), 'holi-codex-hook-fresh-'))
      const fixture = JSON.parse(
        await readFile(
          join(
            dirname(fileURLToPath(import.meta.url)),
            'fixtures',
            'codex-session-start-legacy.json',
          ),
          'utf8',
        ),
      ) as { type: string; command: string; commandWindows: string }
      const legacy =
        platformCommand === 'command'
          ? { type: fixture.type, command: fixture.command, commandWindows: fixture.commandWindows }
          : {
              type: fixture.type,
              command: fixture.command,
              commandWindows: 'powershell.exe -Command "Write-Output user override"',
            }
      const unrelated = { type: 'command', command: 'echo unrelated' }
      const original = {
        arbitrary: { retained: true },
        hooks: {
          SessionStart: [
            { matcher: 'startup', metadata: 'keep', hooks: [legacy, unrelated] },
            { hooks: [{ type: 'prompt', prompt: 'keep' }] },
          ],
          Stop: [{ hooks: [{ type: 'command', command: 'echo stop' }] }],
        },
      }
      const configPath = (vault: string) => join(vault, '.codex', 'hooks.json')
      try {
        for (const vault of [root, fresh]) await mkdir(join(vault, '.codex'), { recursive: true })
        await writeFile(configPath(root), JSON.stringify(original))
        await reconcileCodexSessionStart(fresh)
        const freshConfig = JSON.parse(await readFile(configPath(fresh), 'utf8'))
        const freshEntry = freshConfig.hooks.SessionStart.flatMap(
          (group: { hooks?: unknown[] }) => group.hooks ?? [],
        ).find((entry: { command?: string }) => entry.command !== 'echo unrelated')
        await reconcileCodexSessionStart(root)
        const migratedText = await readFile(configPath(root), 'utf8')
        const migrated = JSON.parse(migratedText)
        const group = migrated.hooks.SessionStart[0]
        const ownEntries = group.hooks.filter(
          (entry: { command?: string }) => entry.command !== 'echo unrelated',
        )
        expect(ownEntries).toHaveLength(1)
        expect(ownEntries[0]).toEqual({
          ...legacy,
          command: freshEntry.command,
          commandWindows:
            platformCommand === 'command' ? freshEntry.commandWindows : legacy.commandWindows,
        })
        expect(ownEntries[0].command).not.toBe(fixture.command)
        expect(migrated.arbitrary).toEqual(original.arbitrary)
        expect(group.matcher).toBe('startup')
        expect(group.metadata).toBe('keep')
        expect(migrated.hooks.SessionStart[1]).toEqual(original.hooks.SessionStart[1])
        expect(migrated.hooks.Stop).toEqual(original.hooks.Stop)
        await reconcileCodexSessionStart(root)
        expect(await readFile(configPath(root), 'utf8')).toBe(migratedText)
      } finally {
        await rm(root, { recursive: true, force: true })
        await rm(fresh, { recursive: true, force: true })
      }
    },
  )

  it('keeps legacy rows while rejecting unsafe associations', () => {
    const row = {
      id: 'p0123456789ab',
      provider: 'codex',
      name: 'Note',
      state: 'idle',
      startedAt: 1,
      conversationId: '01234567-89ab-4cde-8abc-0123456789ab',
    }
    expect(parsePastFile({ 'owner/repo': [row] })['owner/repo']).toEqual([row])
    for (const documentPath of [
      '../secret.md',
      '.codex/config.md',
      '.pi/state.md',
      '.agents/state.md',
      '.holi/memory/fact.md',
    ]) {
      expect(parsePastFile({ 'owner/repo': [{ ...row, documentPath }] })['owner/repo']).toEqual([])
    }
    expect(
      parsePastFile({ 'owner/repo': [{ ...row, documentPath: 'notes/ok.md' }] })['owner/repo'],
    ).toHaveLength(1)
  })

  it('retains the original document association through stop, history storage, and reopen', async () => {
    const root = await mkdtemp(join(tmpdir(), 'holi-document-context-'))
    const historyPath = join(root, 'history.json')
    const vault = join(root, 'vault')
    await mkdir(join(vault, 'notes'), { recursive: true })
    await writeFile(join(vault, 'notes', 'A "quoted" note.md'), '# note')
    const documentPath = 'notes/A "quoted" note.md'
    const conversationId = '01234567-89ab-4cde-8abc-0123456789ab'
    const history: {
      read(): Promise<SessionSummary[]>
      write(rows: SessionSummary[]): Promise<void>
    } = {
      async read() {
        const raw = await readFile(historyPath, 'utf8').catch(() => '{}')
        return parsePastFile(JSON.parse(raw))['owner/repo'] ?? []
      },
      async write(next: SessionSummary[]) {
        await writeFile(historyPath, JSON.stringify({ 'owner/repo': next }))
      },
    }
    const launches: Array<{ generation: string; args: OpenArgs }> = []
    const providers = (): AgentProvider[] => [
      {
        id: 'codex',
        label: 'Codex',
        notInstalled: 'missing',
        installed: () => true,
        configure: async () => ({ dir: join(root, '.codex') }),
        capabilities: { documentContext: true },
        terminal: (_target, opts = {}) => {
          launches.push({ generation: opts.generation!, args: {} as OpenArgs })
          return { bin: 'codex', args: [], env: {} }
        },
      },
    ]
    let args: OpenArgs | undefined
    const makeHost = () =>
      createPtySessions({
        vault: { remote: 'owner/repo', root: vault },
        providers,
        terminals: {
          open(openArgs) {
            args = openArgs
            launches[launches.length - 1]!.args = openArgs
            return { ok: true, id: `terminal-${launches.length}` }
          },
          async close() {
            await args?.onExit?.()
            args?.onRetired?.()
          },
          paste: () => true,
          list: () => [],
          claim: () => true,
          async discard() {
            return true
          },
        },
        bracket: () => undefined,
        binDir: () => null,
        onChange: () => {},
        past: history,
        idleMs: 1,
      })
    try {
      const first = makeHost()
      const started = await first.start('codex', { documentPath }, () => true)
      expect(started.ok).toBe(true)
      if (!started.ok) throw new Error(started.message)
      const generation = launches[0]!.generation
      expect(
        first.documentContext('codex', started.sessionId, 'stale-generation', conversationId),
      ).toBeNull()
      expect(first.bindConversation('codex', started.sessionId, generation, conversationId)).toBe(
        true,
      )
      expect(
        first.documentContext(
          'codex',
          started.sessionId,
          generation,
          '11234567-89ab-4cde-8abc-0123456789ab',
        ),
      ).toBeNull()
      expect(
        first.documentContext('codex', started.sessionId, generation, conversationId),
      ).toContain(JSON.stringify(documentPath))
      const documentFile = join(vault, documentPath)
      const outside = join(root, 'outside.md')
      await writeFile(outside, '# outside the vault')
      await rm(documentFile)
      expect(
        first.documentContext('codex', started.sessionId, generation, conversationId),
      ).toBeNull()
      await symlink(outside, documentFile)
      expect(
        first.documentContext('codex', started.sessionId, generation, conversationId),
      ).toBeNull()
      await rm(documentFile)
      await mkdir(documentFile)
      expect(
        first.documentContext('codex', started.sessionId, generation, conversationId),
      ).toBeNull()
      await rm(documentFile, { recursive: true })
      await writeFile(documentFile, '# restored document')
      expect(
        first.documentContext('codex', started.sessionId, generation, conversationId),
      ).toContain(JSON.stringify(documentPath))
      expect(first.sessions()[0]?.documentPath).toBe(documentPath)
      await first.stop(started.sessionId)
      expect((await first.past())[0]?.documentPath).toBe(documentPath)
      expect(JSON.parse(await readFile(historyPath, 'utf8'))['owner/repo'][0].documentPath).toBe(
        documentPath,
      )
      const second = makeHost()
      const reopened = await second.reopen(started.sessionId, {}, () => true)
      expect(reopened.ok).toBe(true)
      if (!reopened.ok) throw new Error(reopened.message)
      const nextGeneration = launches[1]!.generation
      expect(
        second.documentContext('codex', reopened.sessionId, nextGeneration, conversationId),
      ).toBeNull()
      expect(
        second.bindConversation('codex', reopened.sessionId, nextGeneration, conversationId),
      ).toBe(true)
      expect(
        second.documentContext('codex', reopened.sessionId, nextGeneration, conversationId),
      ).toContain(JSON.stringify(documentPath))
      await second.stop(reopened.sessionId)
      expect(
        second.documentContext('codex', reopened.sessionId, nextGeneration, conversationId),
      ).toBeNull()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('refuses symlink aliases and state paths before launching a terminal', async () => {
    const root = await mkdtemp(join(tmpdir(), 'holi-document-safety-'))
    const vault = join(root, 'vault')
    await mkdir(join(vault, 'notes'), { recursive: true })
    await writeFile(join(vault, 'notes', 'real.md'), '# private')
    await symlink(join(vault, 'notes', 'real.md'), join(vault, 'notes', 'alias.md'))
    const { host, launches } = createSafetyHost(vault)
    try {
      for (const documentPath of [
        'notes/alias.md',
        '.codex/config.md',
        '.pi/state.md',
        '.agents/state.md',
        '.holi/memory/fact.md',
      ]) {
        const result = await host.start('codex', { documentPath }, () => true)
        expect(result.ok).toBe(false)
      }
      expect(launches()).toBe(0)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

function createSafetyHost(root: string) {
  let count = 0
  const provider: AgentProvider = {
    id: 'codex',
    label: 'Codex',
    notInstalled: 'missing',
    installed: () => true,
    configure: async () => ({ dir: root }),
    capabilities: { documentContext: true },
    terminal: () => {
      count += 1
      return { bin: 'codex', args: [], env: {} }
    },
  }
  return {
    host: createPtySessions({
      vault: { remote: 'owner/repo', root },
      providers: () => [provider],
      terminals: {
        open: () => ({ ok: false, message: 'unused' }),
        close: async () => {},
        paste: () => true,
        list: () => [],
        claim: () => true,
        discard: async () => true,
      },
      bracket: () => undefined,
      binDir: () => null,
      onChange: () => {},
    }),
    launches: () => count,
  }
}
