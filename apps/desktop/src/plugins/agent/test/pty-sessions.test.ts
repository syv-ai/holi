import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CONVERSATION_ID,
  createPtySessions,
  nameOf,
  parsePastFile,
  PTY_SESSION_ID,
  type FenceCopy,
} from '../main/host/pty-sessions'
import type { OpenArgs } from '../main/host/terminals'
import { TerminalAppearanceProtocol } from '../main/host/terminal-appearance'
import type { AgentProvider, TerminalOpts } from '../main/provider'

const VAULT = { remote: 'syv/vault', root: '/Users/ada/Holi/syv/vault' }

afterEach(() => {
  vi.useRealTimers()
})

function finishExit(args: OpenArgs | undefined, title?: string) {
  if (!args) return
  return Promise.resolve(args.onExit?.(title)).then(() => args.onRetired?.())
}

function setup(
  providerId: 'codex' | 'pi' = 'codex',
  past?: {
    read(): Promise<import('../main/claude/listing').SessionSummary[]>
    write(rows: import('../main/claude/listing').SessionSummary[]): Promise<void>
  },
  capabilities: AgentProvider['capabilities'] = {},
  closeTerminal?: (id: string, exit: () => void) => Promise<void>,
) {
  vi.useFakeTimers()
  const asked: TerminalOpts[] = []
  const provider: AgentProvider = {
    id: providerId,
    label: providerId === 'pi' ? 'Pi' : 'Codex',
    ...(providerId === 'pi' ? { namesConversation: true } : {}),
    notInstalled: 'Codex is not installed',
    installed: () => true,
    configure: async () => ({ dir: '/home/.codex' }),
    terminal: (target, opts = {}) => {
      targets.push(target)
      asked.push(opts)
      return { bin: '/bin/codex', args: [], env: {} }
    },
    capabilities,
  }
  const opened: OpenArgs[] = []
  const claims = new Map<string, OpenArgs['lease']>()
  const closed: string[] = []
  const pastes: Array<[string, string]> = []
  const edges: string[] = []
  const lists: unknown[] = []
  const histories: unknown[] = []
  const targets: { binDir: string | null }[] = []
  const sessions = createPtySessions({
    vault: VAULT,
    providers: () => [provider],
    ...(past === undefined ? {} : { past }),
    terminals: {
      open: (args) => {
        opened.push(args)
        claims.set(`term-${opened.length}`, args.lease)
        return { ok: true, id: `term-${opened.length}` }
      },
      claim(id, lease) {
        if (!lease() || !claims.has(id)) return false
        claims.set(id, lease)
        return true
      },
      async discard(id, lease) {
        if (claims.get(id) !== lease) return false
        await this.close(id)
        return true
      },
      close: async (id) => {
        claims.delete(id)
        closed.push(id)
        const exit = () => finishExit(opened[Number(id.slice(5)) - 1])
        if (closeTerminal !== undefined) return closeTerminal(id, exit)
        await exit()
      },
      paste: (id, text) => {
        pastes.push([id, text])
        return true
      },
      list: () => [],
    },
    bracket: (id, edge) => edges.push(`${edge}:${id}`),
    binDir: () => '/holi/bin',
    onChange: (list) => lists.push(list),
    onPast: (list) => histories.push(list),
    idleMs: 100,
    log: () => {},
  })
  return { sessions, opened, closed, pastes, edges, asked, lists, histories, targets, provider }
}

describe('nameOf', () => {
  it('is the first line, cut short', () => {
    expect(nameOf('  fix the build\nand more')).toBe('fix the build')
    expect(nameOf('   ')).toBeNull()
    expect(nameOf('x'.repeat(200))).toHaveLength(80)
  })
})

describe('sessions Holi runs', () => {
  it('refuses archived native sessions without history before opening a terminal and retains the archive', async () => {
    const id = 'p0123456789ab'
    const conversationId = '123e4567-e89b-42d3-a456-426614174000'
    const rows: import('../main/claude/listing').SessionSummary[] = [
      {
        id,
        provider: 'pi',
        name: 'Archived work',
        state: 'idle',
        startedAt: 1,
        conversationId,
      },
    ]
    const t = setup('pi', {
      read: async () => rows,
      write: async (next) => {
        rows.splice(0, rows.length, ...next)
      },
    })
    t.provider.canResume = async () => false
    const result = await t.sessions.reopen(id, {}, () => true)
    expect(result).toMatchObject({ ok: false })
    expect(t.opened).toHaveLength(0)
    expect(await t.sessions.past()).toEqual(rows)
  })
  it('clears retained Pi input status on exit and ignores stale reports after id reuse', async () => {
    const t = setup('pi')
    const res = await t.sessions.start('pi', {}, () => true)
    if (!res.ok) throw new Error(res.message)
    const first = t.opened[0]!
    first.onProgramStatus?.({ state: 'blocked', kind: 'question' })
    await finishExit(first)
    first.onProgramStatus?.({ state: 'blocked' })
    expect(t.sessions.sessions()[0]?.state).toBe('idle')
    await t.sessions.stop(res.sessionId)
    const next = await t.sessions.start('pi', { sessionId: res.sessionId }, () => true)
    if (!next.ok) throw new Error(next.message)
    t.opened[1]!.onProgramStatus?.({ state: 'working' })
    first.onProgramStatus?.({ state: 'blocked' })
    expect(t.sessions.sessions()[0]?.state).toBe('working')
    await t.sessions.leave()
    t.opened[1]!.onProgramStatus?.({ state: 'blocked' })
    expect(t.sessions.sessions()).toEqual([])
  })

  it('removes a cleared status without treating the removal as turn completion', async () => {
    const t = setup()
    const res = await t.sessions.start('codex', {}, () => true)
    if (!res.ok) throw new Error(res.message)
    const term = t.opened[0]!
    term.onProgramStatus?.({ state: 'blocked', kind: 'question' })
    term.onProgramStatus?.(null)
    expect(t.sessions.sessions()[0]?.state).toBe('working')
    expect(t.edges).toEqual([`begin:${res.sessionId}`])
    term.onProgramStatus?.({ state: 'idle' })
    expect(t.sessions.sessions()[0]?.state).toBe('idle')
    await t.sessions.leave()
  })
  it('shows a bounded waiting reason for native dialog messages within the producer limit', async () => {
    const t = setup('pi')
    const res = await t.sessions.start('pi', {}, () => true)
    if (!res.ok) throw new Error(res.message)
    const term = t.opened[0]!
    const protocol = new TerminalAppearanceProtocol()
    const message = 'Question '.repeat(200)
    protocol.feed(
      `\x1b]7501;state=blocked:kind=question:msg=${Buffer.from(message).toString('base64')}\x07`,
      term.onProgramStatus,
    )
    expect(t.sessions.sessions()[0]).toMatchObject({
      state: 'needs-you',
      waitingFor: message.slice(0, 160),
    })
    protocol.feed(
      `\x1b]7501;state=working:msg=${Buffer.from('x'.repeat(2049)).toString('base64')}\x07`,
      term.onProgramStatus,
    )
    expect(t.sessions.sessions()[0]?.state).toBe('needs-you')
    protocol.feed('\x1b]7501;state=done\x07', term.onProgramStatus)
    expect(t.sessions.sessions()[0]?.state).toBe('idle')
    await t.sessions.leave()
  })
  it.each(['question', 'permission', 'auth', 'future-kind'])(
    'keeps native %s input pending until resolution',
    async (kind) => {
      const t = setup('pi')
      const res = await t.sessions.start('pi', {}, () => true)
      if (!res.ok) throw new Error(res.message)
      const term = t.opened[0]!
      const protocol = new TerminalAppearanceProtocol()
      const report = `\x1b]7501;state=blocked:kind=${kind}\x07`
      protocol.feed(report.slice(0, -1), term.onProgramStatus)
      protocol.feed(report.slice(-1), term.onProgramStatus)
      term.onInput?.('answer\r')
      term.onOutput?.('redraw\x07')
      t.sessions.noteTurn(res.sessionId, false)
      vi.advanceTimersByTime(500)
      expect(t.sessions.sessions()[0]?.state).toBe('needs-you')
      protocol.feed('\x1b]7501;state=working\x07', term.onProgramStatus)
      expect(t.sessions.sessions()[0]?.state).toBe('working')
      protocol.feed('\x1b]7501;state=done\x07', term.onProgramStatus)
      term.onOutput?.('Would you like anything else?\x1b]9;Turn complete\x07')
      expect(t.sessions.sessions()[0]?.state).toBe('idle')
      await t.sessions.leave()
    },
  )
  it('keeps the root question pending when child records report other states', async () => {
    const t = setup('pi')
    const res = await t.sessions.start('pi', {}, () => true)
    if (!res.ok) throw new Error(res.message)
    const term = t.opened[0]!
    const protocol = new TerminalAppearanceProtocol()
    const feed = (body: string) => protocol.feed(`\x1b]7501;${body}\x07`, term.onProgramStatus)
    feed('state=blocked:kind=question:msg=Um9vdCBxdWVzdGlvbg==')
    for (const state of ['blocked', 'working', 'idle', 'done', 'clear']) {
      feed(`id=child:state=${state}`)
      feed(`id=:state=${state}`)
      expect(t.sessions.sessions()[0]).toMatchObject({
        state: 'needs-you',
        waitingFor: 'Root question',
      })
      expect(t.edges).toEqual([`begin:${res.sessionId}`])
    }
    feed('state=idle')
    expect(t.sessions.sessions()[0]?.state).toBe('idle')
    await t.sessions.leave()
  })
  it('holds a fenced native turn through quiet and copies back only after completion', async () => {
    const t = setup('codex', undefined, { fenced: 'sandbox' })
    const fence = {
      dir: '/scratch/native',
      state: '/scratch/native.agent',
      turnEnded: vi.fn(async () => ({})),
      exited: async () => ({}),
    }
    const res = await t.sessions.start('codex', { prompt: 'Work', fence }, () => true)
    if (!res.ok) throw new Error(res.message)
    const term = t.opened[0]!
    term.onProgramStatus?.({ state: 'working' })
    vi.advanceTimersByTime(500)
    t.sessions.noteTurn(res.sessionId, false)
    expect(fence.turnEnded).not.toHaveBeenCalled()
    expect(t.edges).toEqual([`begin:${res.sessionId}`])
    term.onProgramStatus?.({ state: 'blocked', kind: 'permission' })
    term.onInput?.('yes\r')
    vi.advanceTimersByTime(500)
    expect(t.sessions.sessions()[0]?.state).toBe('needs-you')
    expect(fence.turnEnded).not.toHaveBeenCalled()
    term.onProgramStatus?.({ state: 'working' })
    term.onProgramStatus?.({ state: 'done' })
    await vi.waitFor(() =>
      expect(t.edges).toEqual([`begin:${res.sessionId}`, `end:${res.sessionId}`]),
    )
    expect(fence.turnEnded).toHaveBeenCalledOnce()
    expect(t.sessions.sessions()[0]?.state).toBe('idle')
    await t.sessions.leave()
  })
  it('rejects invalid past ids and providers', () => {
    const rows = parsePastFile({
      'syv/vault': [
        {
          id: 'p0123456789ab',
          provider: 'pi',
          name: 'Valid',
          state: 'idle',
          startedAt: 1,
          conversationId: '123e4567-e89b-42d3-a456-426614174000',
        },
        {
          id: 'not-an-id',
          provider: 'pi',
          name: 'Bad id',
          state: 'idle',
          startedAt: 1,
          conversationId: '123e4567-e89b-42d3-a456-426614174000',
        },
        {
          id: 'p0123456789ab',
          provider: 'Not an agent!',
          name: 'Bad provider',
          state: 'idle',
          startedAt: 1,
          conversationId: '123e4567-e89b-42d3-a456-426614174000',
        },
        {
          id: 'p0123456789ab',
          provider: 'pi',
          name: 'Bad conversation',
          state: 'idle',
          startedAt: 1,
          conversationId: 'not-a-uuid',
        },
      ],
    })
    expect(rows['syv/vault']).toHaveLength(1)
  })

  it('starts one in a terminal of its own, named by its id', async () => {
    const t = setup()
    const res = await t.sessions.start('codex', { cols: 100, rows: 30 }, () => true)
    if (!res.ok) throw new Error(res.message)

    expect(res.sessionId).toMatch(PTY_SESSION_ID)
    expect(t.asked[0]?.session).toBe(res.sessionId)
    expect(t.opened[0]).toMatchObject({
      remote: VAULT.remote,
      cwd: VAULT.root,
      attach: res.sessionId,
      cols: 100,
      rows: 30,
    })
    expect(t.sessions.terminalOf(res.sessionId)).toBe(res.terminalId)
    expect(t.sessions.ownsTerminal(res.terminalId)).toBe(true)
    expect(t.sessions.sessions()).toEqual([
      expect.objectContaining({
        id: res.sessionId,
        provider: 'codex',
        name: 'New session',
        state: 'idle',
      }),
    ])
  })

  it('accepts completion only for the bound conversation and launch generation', async () => {
    const t = setup()
    const res = await t.sessions.start('codex', { prompt: 'Review changes' }, () => true)
    if (!res.ok) throw new Error(res.message)
    const generation = t.asked[0]?.generation
    if (generation === undefined) throw new Error('Terminal launch identity was not supplied')
    const selected = '123e4567-e89b-42d3-a456-426614174000'
    const auxiliary = '123e4567-e89b-42d3-b456-426614174001'

    expect(t.sessions.bindConversation('codex', res.sessionId, generation, selected)).toBe(true)
    expect(
      t.sessions.completeTurn('codex', res.sessionId, generation, {
        conversationId: auxiliary,
        name: 'Wrong thread',
      }),
    ).toBe(false)
    expect(t.sessions.sessions()[0]).toMatchObject({
      name: 'Review changes',
      conversationId: selected,
      state: 'working',
    })
    expect(
      t.sessions.completeTurn('codex', res.sessionId, generation, {
        conversationId: selected,
        name: 'Native session title',
      }),
    ).toBe(true)
    expect(t.sessions.sessions()[0]).toMatchObject({
      name: 'Review changes',
      conversationId: selected,
      state: 'idle',
    })
    expect(t.edges).toContain(`end:${res.sessionId}`)
  })

  it('rejects stale native ownership across generation reuse and early drain', async () => {
    const t = setup()
    const sessionId = 'p0123456789ab'
    const first = await t.sessions.start('codex', { sessionId }, () => true)
    if (!first.ok) throw new Error(first.message)
    const firstGeneration = t.asked[0]?.generation
    if (firstGeneration === undefined) throw new Error('First launch generation was not supplied')
    const conversationId = '123e4567-e89b-42d3-a456-426614174000'

    expect(
      t.sessions.bindConversation('codex', sessionId, `${firstGeneration}0`, conversationId),
    ).toBe(false)
    expect(t.sessions.bindConversation('codex', sessionId, firstGeneration, conversationId)).toBe(
      true,
    )
    await t.sessions.stop(sessionId)

    const reused = await t.sessions.start('codex', { sessionId }, () => true)
    if (!reused.ok) throw new Error(reused.message)
    const reusedGeneration = t.asked[1]?.generation
    if (reusedGeneration === undefined) throw new Error('Reused launch generation was not supplied')
    expect(reusedGeneration).not.toBe(firstGeneration)
    expect(t.sessions.bindConversation('codex', sessionId, firstGeneration, conversationId)).toBe(
      false,
    )
    expect(t.sessions.completeTurn('codex', sessionId, firstGeneration, { conversationId })).toBe(
      false,
    )
    expect(t.sessions.bindConversation('codex', sessionId, reusedGeneration, conversationId)).toBe(
      true,
    )
    await t.sessions.stop(sessionId)
    expect(t.sessions.bindConversation('codex', sessionId, reusedGeneration, conversationId)).toBe(
      false,
    )
    expect(t.sessions.completeTurn('codex', sessionId, reusedGeneration, { conversationId })).toBe(
      false,
    )
    expect(t.sessions.sessions()).toEqual([])
  })

  it('uses native conversation ids for Codex resume and picker sessions without rollouts', async () => {
    const t = setup()
    const resumeId = '123e4567-e89b-42d3-a456-426614174000'
    const nativeId = '123e4567-e89b-42d3-b456-426614174001'
    const resumed = await t.sessions.start('codex', { resume: resumeId }, () => true)
    if (!resumed.ok) throw new Error(resumed.message)
    expect(t.asked[0]?.resume).toBe(resumeId)
    expect(t.asked[0]?.conversation).toBeUndefined()
    expect(t.sessions.sessions()[0]?.conversationId).toBe(resumeId)
    const resumedGeneration = t.asked[0]?.generation
    if (resumedGeneration === undefined) throw new Error('Resume generation was not supplied')
    expect(
      t.sessions.bindConversation('codex', resumed.sessionId, resumedGeneration, nativeId),
    ).toBe(false)
    expect(t.sessions.sessions()[0]?.conversationId).toBe(resumeId)
    expect(
      t.sessions.bindConversation('codex', resumed.sessionId, resumedGeneration, resumeId),
    ).toBe(true)
    expect(t.sessions.sessions()[0]?.conversationId).toBe(resumeId)
    await t.sessions.stop(resumed.sessionId)

    const picker = await t.sessions.start('codex', { resume: 'pick' }, () => true)
    if (!picker.ok) throw new Error(picker.message)
    expect(t.asked[1]?.resume).toBe('pick')
    expect(t.asked[1]?.conversation).toBeUndefined()
    expect(t.sessions.sessions()[0]?.conversationId).toBeUndefined()
    await t.sessions.stop(picker.sessionId)
    expect(t.sessions.sessions()).toEqual([])
  })

  it('is working from a first prompt, and through the vault bracket', async () => {
    const t = setup()
    const res = await t.sessions.start('codex', { prompt: 'Tidy the inbox\nplease' }, () => true)
    if (!res.ok) throw new Error(res.message)
    expect(t.asked[0]?.prompt).toBe('Tidy the inbox\nplease')
    expect(t.sessions.sessions()[0]).toMatchObject({ name: 'Tidy the inbox', state: 'working' })
    expect(t.edges).toEqual([`begin:${res.sessionId}`])

    t.sessions.noteTurn(res.sessionId, false)
    expect(t.sessions.sessions()[0]?.state).toBe('idle')
    expect(t.edges).toEqual([`begin:${res.sessionId}`, `end:${res.sessionId}`])
  })

  it('does not label generic notifications or final prose as needing input', async () => {
    const t = setup()
    const res = await t.sessions.start('codex', {}, () => true)
    if (!res.ok) throw new Error(res.message)
    const term = t.opened[0]!

    term.onInput?.('do it\r')
    expect(t.sessions.sessions()[0]?.state).toBe('working')
    term.onOutput?.('\x1b]9;Approve this command?\x07Final prose')
    expect(t.sessions.sessions()[0]?.state).toBe('working')
  })

  it('is named by what its hook reports, unless it has a name', async () => {
    const t = setup()
    const res = await t.sessions.start('codex', {}, () => true)
    if (!res.ok) throw new Error(res.message)
    t.sessions.noteConversation(res.sessionId, {
      name: 'Plan the week',
      conversationId: '123e4567-e89b-42d3-a456-426614174000',
    })
    t.sessions.noteConversation(res.sessionId, { name: 'Something else' })
    expect(t.sessions.sessions()[0]).toMatchObject({
      name: 'Plan the week',
      conversationId: '123e4567-e89b-42d3-a456-426614174000',
    })
  })

  it('does not report a successful stop when terminal close rejects', async () => {
    const t = setup('codex', undefined, {}, async () => {
      throw new Error('kill failed')
    })
    const started = await t.sessions.start('codex', {}, () => true)
    if (!started.ok) throw new Error(started.message)
    await expect(t.sessions.stop(started.sessionId)).rejects.toThrow(/kill failed/)
    expect(t.sessions.has(started.sessionId)).toBe(true)
  })

  it('does not write closed history for unconfirmed physical close', async () => {
    const cause = new Error('physical proof unavailable')
    const write = vi.fn(async () => {})
    const t = setup('pi', { read: async () => [], write }, {}, async () => {
      throw cause
    })
    const started = await t.sessions.start('pi', {}, () => true)
    if (!started.ok) throw new Error(started.message)
    await expect(t.sessions.leave()).rejects.toThrow('PTY sessions did not drain')
    expect(write).not.toHaveBeenCalled()
    await expect(t.sessions.stop(started.sessionId)).rejects.toBe(cause)
  })

  it('stages closed history but does not expose it until the terminal retires', async () => {
    let rows: Awaited<ReturnType<ReturnType<typeof createPtySessions>['past']>> = []
    const t = setup('codex', {
      read: async () => rows,
      write: async (next) => {
        rows = next
      },
    })
    const started = await t.sessions.start(
      'codex',
      {
        resume: '123e4567-e89b-42d3-a456-426614174000',
      },
      () => true,
    )
    if (!started.ok) throw new Error(started.message)
    const generation = t.asked[0]?.generation
    if (!generation) throw new Error('Codex generation missing')
    expect(
      t.sessions.bindConversation(
        'codex',
        started.sessionId,
        generation,
        '123e4567-e89b-42d3-a456-426614174000',
      ),
    ).toBe(true)
    const term = t.opened[0]!
    await term.onExit?.('Last title')
    expect(rows).toEqual([expect.objectContaining({ id: started.sessionId, name: 'Last title' })])
    expect(t.histories).toEqual([])
    expect(await t.sessions.past()).toEqual([])
    expect(t.sessions.terminalOf(started.sessionId)).toBe(started.terminalId)
    expect(
      await t.sessions.start('codex', { sessionId: started.sessionId }, () => true),
    ).toMatchObject({
      ok: false,
    })
    term.onRetired?.()
    term.onRetired?.()
    expect(t.histories).toEqual([rows])
    expect(await t.sessions.past()).toEqual(rows)
    expect(t.sessions.has(started.sessionId)).toBe(false)
  })

  it('keeps a session in History when it could not be saved, and names it on leaving', async () => {
    const cause = new Error('history write failed')
    const write = vi.fn(async () => {
      throw cause
    })
    const t = setup('codex', { read: async () => [], write })
    const conversationId = '123e4567-e89b-42d3-a456-426614174000'
    const started = await t.sessions.start('codex', { resume: conversationId }, () => true)
    if (!started.ok) throw new Error(started.message)
    const generation = t.asked[0]?.generation
    if (!generation) throw new Error('Codex generation missing')
    expect(
      t.sessions.bindConversation('codex', started.sessionId, generation, conversationId),
    ).toBe(true)
    await expect(t.sessions.stop(started.sessionId)).resolves.toEqual({ ok: true })
    expect(t.sessions.has(started.sessionId)).toBe(false)
    const kept = [expect.objectContaining({ id: started.sessionId, conversationId })]
    expect(await t.sessions.past()).toEqual(kept)
    await expect(t.sessions.leave()).resolves.toEqual({ sessions: kept, error: cause })
  })

  const EARLIER: import('../main/claude/listing').SessionSummary = {
    id: 'p0123456789ab',
    provider: 'codex',
    name: 'Earlier work',
    state: 'idle',
    startedAt: 1,
    conversationId: '123e4567-e89b-42d3-a456-426614174000',
  }

  it('warns when cached history becomes unreadable and clears the warning on recovery', async () => {
    const read = vi.fn(async () => [EARLIER])
    const t = setup('pi', { read, write: async () => {} })
    expect(await t.sessions.past()).toEqual([EARLIER])
    read.mockRejectedValueOnce(new Error('EACCES'))
    expect(await t.sessions.past()).toEqual([EARLIER])
    expect(t.sessions.pastGap()).toBe('unreadable')
    await t.sessions.past()
    expect(t.sessions.pastGap()).toBeNull()
  })

  it('keeps the warning until a failed history save succeeds', async () => {
    const write = vi.fn(async () => {}).mockRejectedValueOnce(new Error('EACCES'))
    const t = setup('pi', { read: async () => [EARLIER], write })
    await t.sessions.past()
    const started = await t.sessions.start('pi', { prompt: 'New work' }, () => true)
    if (!started.ok) throw new Error(started.message)
    await t.sessions.stop(started.sessionId)
    expect(t.sessions.pastGap()).toBe('unreadable')
    await t.sessions.past()
    await vi.waitFor(() => expect(t.sessions.pastGap()).toBeNull())
  })

  it('shows a session it could not save above the earlier ones', async () => {
    const t = setup('pi', {
      read: async () => [EARLIER],
      write: () => Promise.reject(new Error('history write failed')),
    })
    await t.sessions.past()
    const started = await t.sessions.start('pi', { prompt: 'New work' }, () => true)
    if (!started.ok) throw new Error(started.message)
    await t.sessions.stop(started.sessionId)
    expect(t.histories.at(-1)).toEqual([
      expect.objectContaining({ id: started.sessionId }),
      EARLIER,
    ])
  })

  it('does not call a reopened session missing while the history still lists it', async () => {
    const t = setup('codex', {
      read: async () => [EARLIER],
      write: () => Promise.reject(new Error('history write failed')),
    })
    expect(await t.sessions.reopen(EARLIER.id, {}, () => true)).toMatchObject({ ok: true })
    await t.sessions.stop(EARLIER.id)
    await expect(t.sessions.leave()).resolves.toMatchObject({ sessions: [] })
  })

  it('opens a listed session while the history cannot be read', async () => {
    const t = setup('pi', {
      read: () => Promise.reject(new Error('EACCES')),
      write: async () => {},
    })
    const started = await t.sessions.start('pi', { prompt: 'New work' }, () => true)
    if (!started.ok) throw new Error(started.message)
    await t.sessions.stop(started.sessionId)
    await expect(t.sessions.reopen(started.sessionId, {}, () => true)).resolves.toMatchObject({
      ok: true,
      sessionId: started.sessionId,
    })
    expect(await t.sessions.past()).toEqual([])
  })

  it('saves the sessions that ended meanwhile when the history can be read again', async () => {
    let rows = [EARLIER]
    const read = vi.fn(async () => rows).mockRejectedValue(new Error('EACCES'))
    const t = setup('pi', {
      read,
      write: async (next) => {
        rows = next
      },
    })
    const started = await t.sessions.start('pi', { prompt: 'New work' }, () => true)
    if (!started.ok) throw new Error(started.message)
    await t.sessions.stop(started.sessionId)
    expect(rows).toEqual([EARLIER])
    read.mockImplementation(async () => rows)
    const listed = [expect.objectContaining({ id: started.sessionId }), EARLIER]
    expect(await t.sessions.past()).toEqual(listed)
    await vi.waitFor(() => expect(rows).toEqual(listed))
  })

  it('does not leave while a history write is still running', async () => {
    const write = vi
      .fn<() => Promise<void>>(() => new Promise(() => {}))
      .mockRejectedValueOnce(new Error('history write failed'))
    const t = setup('pi', { read: async () => [], write })
    const started = await t.sessions.start('pi', { prompt: 'New work' }, () => true)
    if (!started.ok) throw new Error(started.message)
    await t.sessions.stop(started.sessionId)
    const leaving = expect(t.sessions.leave()).rejects.toThrow('did not drain')
    await vi.advanceTimersByTimeAsync(60_000)
    await leaving
  })

  it('pastes an ask unsent, and stops by ending its terminal', async () => {
    const t = setup()
    const res = await t.sessions.start('codex', {}, () => true)
    if (!res.ok) throw new Error(res.message)
    t.opened[0]!.onInput?.('\r')

    expect(t.sessions.send(res.sessionId, 'look at Q4.md', () => true)).toEqual({
      ok: true,
      terminalId: res.terminalId,
    })
    expect(t.pastes).toEqual([[res.terminalId, 'look at Q4.md']])

    await t.sessions.stop(res.sessionId)
    expect(t.closed).toEqual([res.terminalId])
    expect(t.sessions.has(res.sessionId)).toBe(false)
    expect(t.edges.at(-1)).toBe(`forget:${res.sessionId}`)
    expect(t.sessions.send(res.sessionId, 'hello', () => true).ok).toBe(false)
  })

  it('clears an exited Pi turn without leaving a working state or bracket', async () => {
    const t = setup('pi')
    const started = await t.sessions.start('pi', { prompt: 'Do work' }, () => true)
    if (!started.ok) throw new Error(started.message)
    expect(t.sessions.sessions()[0]?.state).toBe('working')
    expect(t.edges).toEqual([`begin:${started.sessionId}`])

    await finishExit(t.opened[0])
    expect(t.sessions.sessions()[0]?.state).toBe('idle')
    expect(t.edges).toEqual([`begin:${started.sessionId}`, `forget:${started.sessionId}`])
    t.opened[0]?.onInput?.('\r')
    expect(t.sessions.sessions()[0]?.state).toBe('idle')
    expect(t.edges).toEqual([`begin:${started.sessionId}`, `forget:${started.sessionId}`])
  })

  it('keeps Pi conversation UUIDs separate from Holi PTY ids', async () => {
    const t = setup('pi')
    const result = await t.sessions.start('pi', {}, () => true)
    if (!result.ok) throw new Error(result.message)
    expect(result.sessionId).toMatch(PTY_SESSION_ID)
    expect(t.asked[0]?.session).toBe(result.sessionId)
    expect(t.asked[0]?.conversation).toMatch(CONVERSATION_ID)
    expect(t.asked[0]?.conversation).not.toBe(result.sessionId)
  })

  it('persists closed sessions locally and reopens the same conversation and PTY id', async () => {
    let history: import('../main/claude/listing').SessionSummary[] = []
    const store = {
      read: async () => history,
      write: async (rows: typeof history) => {
        history = rows
      },
    }
    const first = setup('pi', store)
    const started = await first.sessions.start('pi', {}, () => true)
    if (!started.ok) throw new Error(started.message)
    await first.sessions.stop(started.sessionId)
    await first.sessions.past()
    expect(history[0]).toMatchObject({ id: started.sessionId, provider: 'pi' })
    const conversationId = history[0]?.conversationId
    const reopened = setup('pi', store)
    expect(await reopened.sessions.hasPast(started.sessionId)).toBe(true)
    const result = await reopened.sessions.reopen(started.sessionId, {}, () => true)
    expect(result).toMatchObject({ ok: true, sessionId: started.sessionId })
    expect(reopened.asked[0]).toMatchObject({ session: started.sessionId, resume: conversationId })
    expect(reopened.sessions.sessions()[0]?.id).toBe(started.sessionId)
  })

  it('preserves Codex history until a reopened session binds its native conversation', async () => {
    let history: import('../main/claude/listing').SessionSummary[] = []
    const store = {
      read: async () => history,
      write: async (rows: typeof history) => {
        history = rows
      },
    }
    const first = setup('codex', store)
    const started = await first.sessions.start('codex', {}, () => true)
    if (!started.ok) throw new Error(started.message)
    const originalId = '123e4567-e89b-42d3-a456-426614174000'
    const firstGeneration = first.asked[0]?.generation
    if (!firstGeneration) throw new Error('Codex generation missing')
    expect(
      first.sessions.bindConversation('codex', started.sessionId, firstGeneration, originalId),
    ).toBe(true)
    await first.sessions.stop(started.sessionId)

    const reopened = setup('codex', store)
    const opening = reopened.sessions.reopen(started.sessionId, {}, () => true)
    await vi.waitFor(() => expect(reopened.opened).toHaveLength(1))
    expect(await opening).toMatchObject({ ok: true })
    await reopened.sessions.stop(started.sessionId)
    expect(await reopened.sessions.past()).toEqual([
      expect.objectContaining({ id: started.sessionId, conversationId: originalId }),
    ])

    const mismatch = setup('codex', store)
    const mismatchedReopen = await mismatch.sessions.reopen(started.sessionId, {}, () => true)
    expect(mismatchedReopen).toMatchObject({ ok: true })
    const mismatchedGeneration = mismatch.asked[0]?.generation
    if (!mismatchedGeneration) throw new Error('Codex generation missing')
    const otherId = '323e4567-e89b-42d3-a456-426614174000'
    expect(
      mismatch.sessions.bindConversation('codex', started.sessionId, mismatchedGeneration, otherId),
    ).toBe(false)
    expect(mismatch.sessions.sessions()[0]?.conversationId).toBe(originalId)
    expect(
      mismatch.sessions.completeTurn('codex', started.sessionId, mismatchedGeneration, {
        conversationId: otherId,
      }),
    ).toBe(false)
    await mismatch.sessions.stop(started.sessionId)

    const bound = setup('codex', store)
    const reopenedBound = await bound.sessions.reopen(started.sessionId, {}, () => true)
    expect(reopenedBound).toMatchObject({ ok: true })
    const generation = bound.asked[0]?.generation
    if (!generation) throw new Error('Codex generation missing')
    const actualId = '223e4567-e89b-42d3-a456-426614174000'
    expect(
      bound.sessions.bindConversation('codex', started.sessionId, generation, originalId),
    ).toBe(true)
    expect(bound.sessions.bindConversation('codex', started.sessionId, generation, actualId)).toBe(
      true,
    )
    await bound.sessions.stop(started.sessionId)
    expect(await bound.sessions.past()).toEqual([
      expect.objectContaining({ id: started.sessionId, conversationId: actualId }),
    ])
  })

  it('keeps a quickly exited reopened conversation in History', async () => {
    let history: import('../main/claude/listing').SessionSummary[] = []
    const store = {
      read: async () => history,
      write: async (rows: typeof history) => {
        history = rows
      },
    }
    const first = setup('pi', store)
    const started = await first.sessions.start('pi', { name: 'Original' }, () => true)
    if (!started.ok) throw new Error(started.message)
    await first.sessions.stop(started.sessionId)
    await first.sessions.past()

    const reopened = setup('pi', store)
    const opening = reopened.sessions.reopen(started.sessionId, {}, () => true)
    await vi.waitFor(() => expect(reopened.opened).toHaveLength(1))
    await reopened.sessions.stop(started.sessionId)
    expect(await opening).toMatchObject({ ok: true })
    expect(await reopened.sessions.past()).toEqual([
      expect.objectContaining({ id: started.sessionId, name: 'Original' }),
    ])
  })

  it('keeps an unnamed session’s last terminal title in History', async () => {
    const t = setup('pi')
    const started = await t.sessions.start('pi', {}, () => true)
    if (!started.ok) throw new Error(started.message)
    await finishExit(t.opened[0], 'Pi plan')
    expect(t.sessions.has(started.sessionId)).toBe(true)
    await t.sessions.stop(started.sessionId)
    expect(await t.sessions.past()).toEqual([
      expect.objectContaining({ id: started.sessionId, name: 'Pi plan' }),
    ])
  })

  it('keeps an exited Pi session open with its terminal attached until explicitly stopped', async () => {
    const t = setup('pi')
    const started = await t.sessions.start('pi', {}, () => true)
    if (!started.ok) throw new Error(started.message)

    await finishExit(t.opened[0], 'Pi terminal title')

    expect(t.sessions.has(started.sessionId)).toBe(true)
    expect(t.sessions.terminalOf(started.sessionId)).toBe(started.terminalId)
    expect(t.sessions.sessions()).toEqual([
      expect.objectContaining({ id: started.sessionId, provider: 'pi', name: 'Pi terminal title' }),
    ])
    expect(await t.sessions.past()).toEqual([])

    await t.sessions.stop(started.sessionId)
    expect(t.sessions.has(started.sessionId)).toBe(false)
  })

  it('forks a live Pi conversation under a new UUID and does not persist native picker sessions', async () => {
    const t = setup('pi')
    const original = await t.sessions.start('pi', {}, () => true)
    if (!original.ok) throw new Error(original.message)
    const fork = await t.sessions.duplicate(original.sessionId, {}, () => true)
    if (!fork.ok) throw new Error(fork.message)
    expect(fork.sessionId).not.toBe(original.sessionId)
    expect(t.asked[1]).toMatchObject({ fork: t.asked[0]?.conversation })
    expect(t.asked[1]?.conversation).toMatch(CONVERSATION_ID)

    const picker = await t.sessions.start('pi', { resume: 'pick' }, () => true)
    if (!picker.ok) throw new Error(picker.message)
    expect(t.asked[2]?.session).toMatch(PTY_SESSION_ID)
    expect(t.asked[2]?.conversation).toBeUndefined()
    finishExit(t.opened[2])
    expect(await t.sessions.past()).toEqual([])
  })

  it('resumes a native UUID under a new PTY id and rejects invalid conversation identifiers', async () => {
    const t = setup('pi')
    const conversationId = '123e4567-e89b-42d3-a456-426614174000'
    const resumed = await t.sessions.start('pi', { resume: conversationId }, () => true)
    if (!resumed.ok) throw new Error(resumed.message)
    expect(resumed.sessionId).toMatch(PTY_SESSION_ID)
    expect(resumed.sessionId).not.toBe(conversationId)
    expect(t.asked[0]).toMatchObject({ session: resumed.sessionId, resume: conversationId })
    expect(t.sessions.sessions()[0]?.conversationId).toBe(conversationId)
    expect(await t.sessions.start('pi', { resume: 'not-a-uuid' }, () => true)).toMatchObject({
      ok: false,
    })
    expect(await t.sessions.start('pi', { fork: 'not-a-uuid' }, () => true)).toMatchObject({
      ok: false,
    })
  })

  it('refuses a provider it does not run', async () => {
    const t = setup()
    expect((await t.sessions.start('claude', {}, () => true)).ok).toBe(false)
  })

  it('runs a background provider only for its sign-in, which reads no turns off its terminal', async () => {
    const background = {} as NonNullable<AgentProvider['capabilities']['background']>
    const t = setup('codex', undefined, { background })
    expect((await t.sessions.start('codex', {}, () => true)).ok).toBe(false)

    const res = await t.sessions.start('codex', { login: true }, () => true)
    if (!res.ok) throw new Error(res.message)
    expect(t.asked[0]?.login).toBe(true)
    expect(await t.sessions.start('codex', { login: true }, () => true)).toEqual(res)
    t.opened[0]!.onInput?.('/login\r')
    expect(t.sessions.sessions()).toEqual([
      expect.objectContaining({ id: res.sessionId, state: 'idle' }),
    ])
    expect(t.edges).toEqual([])

    await t.sessions.stop(res.sessionId)
    expect(t.sessions.sessions()).toEqual([])
  })

  it('does not create a sign-in terminal when the vault is left during configuration', async () => {
    const t = setup('codex', undefined, {
      background: {} as NonNullable<AgentProvider['capabilities']['background']>,
    })
    let finish!: (value: { dir: string }) => void
    t.provider.configure = () => new Promise((resolve) => (finish = resolve))

    const starting = t.sessions.start('codex', { login: true }, () => true)
    const leaving = t.sessions.leave()
    finish({ dir: '/home/.codex' })

    await leaving
    expect(await starting).toMatchObject({ ok: false })
    expect(t.opened).toEqual([])
    expect(t.sessions.sessions()).toEqual([])
  })

  it('reports an in-flight sign-in failure once during leave', async () => {
    const t = setup('codex', undefined, {
      background: {} as NonNullable<AgentProvider['capabilities']['background']>,
    })
    const cause = new Error('configure failed synchronously')
    t.provider.configure = () => {
      throw cause
    }
    const started = t.sessions
      .start('codex', { login: true }, () => true)
      .catch((error: unknown) => error)
    await expect(t.sessions.leave()).rejects.toMatchObject({ errors: [cause] })
    expect(await started).toBe(cause)
  })

  it('does not create a sign-in terminal when the vault is left during the first-spawn notice', async () => {
    const t = setup('codex', undefined, {
      background: {} as NonNullable<AgentProvider['capabilities']['background']>,
    })
    let finish!: (value: boolean) => void
    t.provider.firstSpawn = {
      take: () => new Promise((resolve) => (finish = resolve)),
      notice: 'Sign in',
    }

    const starting = t.sessions.start('codex', { login: true }, () => true)
    for (let i = 0; i < 10 && finish === undefined; i++) await Promise.resolve()
    const leaving = t.sessions.leave()
    finish(true)

    await leaving
    expect(await starting).toMatchObject({ ok: false })
    expect(t.opened).toEqual([])
    expect(t.sessions.sessions()).toEqual([])
  })

  it('runs a fenced one in its folder, copying back before its turn closes, and says when that failed', async () => {
    const t = setup('codex', undefined, { fenced: 'sandbox' })
    let copied!: (copy: FenceCopy) => void
    const fence = {
      dir: '/scratch/abc',
      state: '/scratch/abc.agent',
      turnEnded: vi.fn(() => {
        return new Promise<FenceCopy>((resolve) => (copied = resolve))
      }),
      exited: vi.fn(async () => ({})),
    }
    const res = await t.sessions.start('codex', { prompt: 'Make the app', fence }, () => true)
    if (!res.ok) throw new Error(res.message)
    expect(t.opened[0]?.cwd).toBe('/scratch/abc')
    expect(t.asked[0]?.fence).toEqual({ dir: '/scratch/abc', state: '/scratch/abc.agent' })
    expect(t.targets[0]?.binDir).toBeNull()

    t.sessions.noteTurn(res.sessionId, false)
    expect(fence.turnEnded).toHaveBeenCalledOnce()
    expect(t.edges).toEqual([`begin:${res.sessionId}`])
    const error = 'Holi did not copy back notes/Plan.app/app.yaml: something else put it there.'
    copied({ error, leftOut: 'Holi left out what it may not write: notes/Plan.app/.env.' })
    await vi.waitFor(() =>
      expect(t.edges).toEqual([`begin:${res.sessionId}`, `end:${res.sessionId}`]),
    )
    expect(t.sessions.sessions()[0]).toMatchObject({
      outcome: 'failed',
      error,
      message: 'Holi left out what it may not write: notes/Plan.app/.env.',
    })

    await t.sessions.stop(res.sessionId)
    expect(fence.exited).toHaveBeenCalledOnce()
  })

  it('keeps the final copy error after the terminal exits until the vault is left', async () => {
    const t = setup('codex', undefined, { fenced: 'sandbox' })
    let finish!: (result: FenceCopy) => void
    const fence = {
      dir: '/scratch/abc',
      state: '/scratch/abc.agent',
      turnEnded: async () => ({}),
      exited: () => new Promise<FenceCopy>((resolve) => (finish = resolve)),
    }
    const started = await t.sessions.start('codex', { prompt: 'Make the app', fence }, () => true)
    if (!started.ok) throw new Error(started.message)
    finishExit(t.opened[0])
    expect(t.sessions.sessions()[0]).toMatchObject({ id: started.sessionId, copying: true })
    expect(t.sessions.has(started.sessionId)).toBe(true)
    finish({ error: 'Holi could not copy back app.yaml.' })
    await vi.waitFor(() =>
      expect(t.sessions.sessions()[0]).toMatchObject({
        id: started.sessionId,
        closed: true,
        outcome: 'failed',
        error: 'Holi could not copy back app.yaml.',
      }),
    )
    expect(t.sessions.has(started.sessionId)).toBe(false)
    expect(t.edges).toEqual([`begin:${started.sessionId}`, `forget:${started.sessionId}`])
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(t.sessions.sessions()[0]).toMatchObject({
      id: started.sessionId,
      error: 'Holi could not copy back app.yaml.',
    })
    await t.sessions.leave()
    expect(t.sessions.sessions()).toEqual([])
  })

  it('does not stop a fenced session before its final copy resolves', async () => {
    const t = setup('codex', undefined, { fenced: 'sandbox' })
    let finish!: (result: FenceCopy) => void
    const fence = {
      dir: '/scratch/abc',
      state: '/scratch/abc.agent',
      turnEnded: async () => ({}),
      exited: () => new Promise<FenceCopy>((resolve) => (finish = resolve)),
    }
    const started = await t.sessions.start('codex', { prompt: 'Make the app', fence }, () => true)
    if (!started.ok) throw new Error(started.message)
    t.opened[0]?.onInput?.('\r')

    let stopped = false
    const stopping = t.sessions.stop(started.sessionId).then((result) => {
      stopped = true
      return result
    })
    await Promise.resolve()
    expect(stopped).toBe(false)
    expect(t.sessions.has(started.sessionId)).toBe(true)
    expect(t.sessions.sessions()[0]).toMatchObject({ id: started.sessionId, copying: true })
    expect(t.edges).toEqual([`begin:${started.sessionId}`])

    finish({ error: 'Final copy failed.' })
    await stopping
    await vi.waitFor(() =>
      expect(t.sessions.sessions()[0]).toMatchObject({
        id: started.sessionId,
        closed: true,
        error: 'Final copy failed.',
      }),
    )
    expect(t.sessions.has(started.sessionId)).toBe(false)
    expect(t.edges).toEqual([`begin:${started.sessionId}`, `forget:${started.sessionId}`])
  })

  it('commits a failed append with a later one and leaves', async () => {
    let writes = 0
    let history: import('../main/claude/listing').SessionSummary[] = []
    const store = {
      read: async () => history,
      write: async (rows: typeof history) => {
        writes += 1
        if (writes === 1) throw new Error('write failed')
        history = rows
      },
    }
    const t = setup('pi', store)
    const first = await t.sessions.start('pi', { prompt: 'First' }, () => true)
    const second = await t.sessions.start('pi', { prompt: 'Second' }, () => true)
    if (!first.ok || !second.ok) throw new Error('Pi session did not start')

    await expect(t.sessions.leave()).resolves.toBeNull()
    expect(writes).toBe(2)
    expect(history.map((row) => row.id)).toEqual([second.sessionId, first.sessionId])
    expect(t.sessions.has(first.sessionId)).toBe(false)
  })

  it('persists active and already-exited Pi sessions when leaving the vault', async () => {
    let history: import('../main/claude/listing').SessionSummary[] = []
    const store = {
      read: async () => history,
      write: async (rows: typeof history) => {
        history = rows
      },
    }
    const t = setup('pi', store)
    const active = await t.sessions.start('pi', { prompt: 'Still working' }, () => true)
    const exited = await t.sessions.start('pi', { name: 'Already finished' }, () => true)
    if (!active.ok || !exited.ok) throw new Error('Pi session did not start')
    finishExit(t.opened[1])
    await t.sessions.leave()

    expect(history).toHaveLength(2)
    expect(history).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: active.sessionId, name: 'Still working' }),
        expect.objectContaining({ id: exited.sessionId, name: 'Already finished' }),
      ]),
    )
    expect(t.sessions.sessions()).toEqual([])
    expect(t.edges).toContain(`forget:${active.sessionId}`)
  })

  it('retains final omissions but expires a clean final copy', async () => {
    const t = setup('codex', undefined, { fenced: 'sandbox' })
    const fenced = (copy: FenceCopy) => ({
      dir: '/scratch/abc',
      state: '/scratch/abc.agent',
      turnEnded: async () => ({}),
      exited: async () => copy,
    })
    const partial = await t.sessions.start(
      'codex',
      {
        fence: fenced({ leftOut: 'Holi left out app.local.yaml.' }),
      },
      () => true,
    )
    const clean = await t.sessions.start('codex', { fence: fenced({}) }, () => true)
    if (!partial.ok || !clean.ok) throw new Error('fenced session did not start')
    finishExit(t.opened[0])
    finishExit(t.opened[1])
    await vi.waitFor(() => expect(t.sessions.sessions()).toHaveLength(2))
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(t.sessions.sessions()).toEqual([
      expect.objectContaining({
        id: partial.sessionId,
        message: 'Holi left out app.local.yaml.',
      }),
    ])
  })

  it('refuses a fence its provider cannot keep', async () => {
    const t = setup()
    const fence = {
      dir: '/scratch/abc',
      state: '/scratch/abc.agent',
      turnEnded: async () => ({}),
      exited: async () => ({}),
    }
    expect(await t.sessions.start('codex', { prompt: 'x', fence }, () => true)).toEqual({
      ok: false,
      message: 'Codex cannot run fenced to a folder.',
    })
    expect(t.opened).toEqual([])
  })
})
