import { createStore } from 'jotai'
import { beforeEach, expect, test, vi } from 'vitest'
import { createAgentTabClose } from '../main/host/tab-close'
import {
  agentSessionsAtom,
  agentHistoryAtom,
  agentTerminalsAtom,
  agentVault,
  agentEvents,
  askTargetsAtom,
  defaultAgentTargetAtom,
  type AgentSession,
  type AgentTerminal,
} from '../renderer/state/sessions'
import {
  duplicateSessionAtom,
  openSessionAtom,
  sendToAgentAtom,
  startSessionAtom,
  stopSessionAtom,
} from '../renderer/state/send'
import { receivePtyData, registerSessionTerminal } from '../renderer/lib/session-terminals'
import { agentsViewAtom, viewTerminalsAtom } from '../renderer/state/agents-view'
import {
  showSessionAtom,
  startConversationViewAtom,
  startViewSessionAtom,
} from '../renderer/state/session-view'
import { pickedProviderAtom } from '../renderer/state/providers'
import {
  activeRemoteAtom,
  activeSurfaceIdAtom,
  toast,
  agentsSelectionAtom,
  appModeAtom,
  closeSurfaceTabAtom,
  openSurfaceAtom,
  openDocumentAtom,
  openDocumentRequestAtom,
  surfaceTabIdsAtom,
} from '@/plugin-api'

const session = (over: Partial<AgentSession> & { id: string }): AgentSession => ({
  provider: 'claude',
  name: 'New session',
  state: 'idle',
  ...over,
})

const terminal = (id: string, launchedFor: string | null, title = ''): AgentTerminal => ({
  id,
  launchedFor,
  title,
})

const open = vi.fn()
const start = vi.fn()
const send = vi.fn()
const stop = vi.fn()
const duplicate = vi.fn()
const detach = vi.fn()
const closeTabs = vi.fn()
const pending = () => new Promise<never>(() => {})
const deferred = <T>() => {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

vi.mock('../renderer/agent-cap', () => ({
  agentCap: {
    open: (_remote: string, args: unknown) => open(args),
    start: (_remote: string, args: unknown) => start(args),
    send: (_remote: string, args: unknown) => send(args),
    stop: (_remote: string, { id }: { id: string }) => stop(id),
    duplicate: (_remote: string, args: unknown) => duplicate(args),
    detach: (remote: string, { id }: { id: string }) => detach(remote, id),
    closeTabs: (remote: string, args: unknown) => closeTabs(remote, args),
    history: () => pending(),
    sessions: () => pending(),
    terminals: () => pending(),
  },
}))

beforeEach(() => {
  for (const fn of [open, start, send, stop, duplicate, detach, closeTabs]) fn.mockReset()
  closeTabs.mockResolvedValue({ ok: true })
  open.mockResolvedValue({ ok: true, terminalId: 'opened' })
  start.mockResolvedValue({ ok: true, sessionId: 'p0123456789ab', terminalId: 'started' })
  send.mockResolvedValue({ ok: true, terminalId: 'sent' })
  stop.mockResolvedValue({ ok: true })
  duplicate.mockResolvedValue({ ok: true, sessionId: 'copy0000', terminalId: 'copied' })
})

function storeWith(sessions: AgentSession[] = [], terminals: AgentTerminal[] = []) {
  const store = createStore()
  store.set(activeRemoteAtom, 'o/vault')
  store.set(agentSessionsAtom, sessions)
  store.set(agentTerminalsAtom, terminals)
  return store
}

const shown = (store: ReturnType<typeof createStore>): string | null =>
  store.get(activeSurfaceIdAtom('agent'))

test('opening a session reuses the window Holi opened for it', async () => {
  const store = storeWith([session({ id: 'aaaaaaaa' })], [terminal('t-a', 'aaaaaaaa')])
  await store.set(openSessionAtom, 'aaaaaaaa')

  expect(open).not.toHaveBeenCalled()
  expect(store.get(viewTerminalsAtom)).toEqual({ aaaaaaaa: 't-a' })
  expect(store.get(agentsViewAtom)).toEqual({ kind: 'session', id: 'aaaaaaaa' })
  expect(store.get(agentsSelectionAtom)).toEqual({ owner: 'agent', id: 'session:aaaaaaaa' })
  expect(store.get(surfaceTabIdsAtom('agent'))).toHaveLength(0)
  expect(shown(store)).toBeNull()
})

test('opening a stopped Pi conversation uses its own terminal rather than Claude respawn', async () => {
  const store = storeWith()
  const id = 'p0123456789ab'
  store.set(agentHistoryAtom, [session({ id, provider: 'pi' })])

  const result = await store.set(showSessionAtom, { session: id, live: false })

  expect(result).toEqual({ ok: true })
  expect(store.get(agentsViewAtom)).toEqual({ kind: 'session', id })
})

test.each([
  ['claude', 'aaaaaaaa'],
  ['codex', 'j0123456789ab'],
  ['pi', 'p0123456789ab'],
] as const)('reopening a closed %s tab selects the retained terminal', async (provider, id) => {
  const terminalId = `retained-${provider}-terminal`
  const store = storeWith([session({ id, provider })], [terminal(terminalId, id)])

  const result = await store.set(openSessionAtom, id)

  expect(result).toEqual({ ok: true })
  expect(open).not.toHaveBeenCalled()
  expect(store.get(viewTerminalsAtom)).toEqual({ [id]: terminalId })
  expect(store.get(agentsViewAtom)).toEqual({ kind: 'session', id })
})

test('opening a session does not reuse its launched terminal after it shows another session', async () => {
  const alpha = 'aaaaaaaa'
  const beta = 'bbbbbbbb'
  const store = storeWith(
    [session({ id: alpha }), session({ id: beta, name: 'Beta' })],
    [terminal('terminal', alpha, 'Beta')],
  )
  store.set(viewTerminalsAtom, { [alpha]: 'terminal' })
  const focused = vi.fn()
  const unregister = registerSessionTerminal('terminal', { focus: focused, write: () => {} })

  await store.set(openSessionAtom, alpha)

  expect(open).toHaveBeenCalledWith({ attach: alpha, cols: 80, rows: 24 })
  expect(focused).not.toHaveBeenCalled()
  expect(store.get(viewTerminalsAtom)).toEqual({ [alpha]: 'opened' })
  expect(store.get(agentsViewAtom)).toEqual({ kind: 'session', id: alpha })
  unregister()
})

test('a missing Codex job is reported when its attach is refused', async () => {
  const id = 'j0123456789ab'
  open.mockResolvedValueOnce({ ok: false, message: 'That Codex job has expired.' })
  const store = storeWith([session({ id, provider: 'codex' })])

  await expect(store.set(openSessionAtom, id)).resolves.toEqual({
    ok: false,
    message: 'That Codex job has expired.',
  })
  expect(open).toHaveBeenCalledWith({ attach: id, cols: 80, rows: 24 })
})

test('opening a session with no window attaches a new one', async () => {
  const store = storeWith([session({ id: 'aaaaaaaa' })])
  await store.set(openSessionAtom, 'aaaaaaaa')

  expect(open).toHaveBeenCalledWith({ attach: 'aaaaaaaa', cols: 80, rows: 24 })
  expect(store.get(viewTerminalsAtom)).toEqual({ aaaaaaaa: 'opened' })
  expect(store.get(agentsViewAtom)).toEqual({ kind: 'session', id: 'aaaaaaaa' })
  expect(store.get(agentsSelectionAtom)).toEqual({ owner: 'agent', id: 'session:aaaaaaaa' })
  expect(store.get(surfaceTabIdsAtom('agent'))).toHaveLength(0)
  expect(shown(store)).toBeNull()
})

test('a pending attach cannot land after switching vaults', async () => {
  const attach = deferred<{ ok: true; terminalId: string }>()
  open.mockReturnValueOnce(attach.promise)
  const store = storeWith([session({ id: 'aaaaaaaa' })])
  const opening = store.set(openSessionAtom, 'aaaaaaaa')

  store.set(activeRemoteAtom, 'o/other')
  attach.resolve({ ok: true, terminalId: 'from-old-vault' })

  await expect(opening).resolves.toEqual({ ok: true })
  expect(store.get(viewTerminalsAtom)).toEqual({})
  expect(store.get(agentsViewAtom)).toEqual({ kind: 'home' })
})

test('a pending attach is invalidated by leaving and returning to the same vault', async () => {
  const attach = deferred<{ ok: true; terminalId: string }>()
  open.mockReturnValueOnce(attach.promise)
  const store = storeWith([session({ id: 'aaaaaaaa' })])
  const opening = store.set(openSessionAtom, 'aaaaaaaa')

  store.set(activeRemoteAtom, 'o/other')
  store.set(activeRemoteAtom, 'o/vault')
  attach.resolve({ ok: true, terminalId: 'from-old-selection' })

  await expect(opening).resolves.toEqual({ ok: true })
  expect(store.get(viewTerminalsAtom)).toEqual({})
  expect(store.get(agentsViewAtom)).toEqual({ kind: 'home' })
})

test('only the newest attach lands when same-vault opens resolve out of order', async () => {
  const older = deferred<{ ok: true; terminalId: string }>()
  const newer = deferred<{ ok: true; terminalId: string }>()
  open.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise)
  const store = storeWith([session({ id: 'aaaaaaaa' }), session({ id: 'bbbbbbbb' })])
  const first = store.set(openSessionAtom, 'aaaaaaaa')
  const second = store.set(openSessionAtom, 'bbbbbbbb')

  newer.resolve({ ok: true, terminalId: 'newer' })
  await second
  older.resolve({ ok: true, terminalId: 'older' })
  await first

  expect(store.get(viewTerminalsAtom)).toEqual({ bbbbbbbb: 'newer' })
  expect(store.get(agentsViewAtom)).toEqual({ kind: 'session', id: 'bbbbbbbb' })
})

test('a document open invalidates a pending session attach and keeps its navigation', async () => {
  const attach = deferred<{ ok: true; terminalId: string }>()
  open.mockReturnValueOnce(attach.promise)
  const store = storeWith([session({ id: 'aaaaaaaa' })])
  const focused = vi.fn()
  const unregister = registerSessionTerminal('stale-session', { focus: focused, write: () => {} })
  const opening = store.set(openSessionAtom, 'aaaaaaaa')

  store.set(openDocumentAtom, 'notes/newer.md')
  const navigation = store.get(openDocumentRequestAtom)
  expect(navigation).toMatchObject({ path: 'notes/newer.md' })

  attach.resolve({ ok: true, terminalId: 'stale-session' })
  await expect(opening).resolves.toEqual({ ok: true })

  expect(store.get(openDocumentRequestAtom)).toBe(navigation)
  expect(store.get(viewTerminalsAtom)).toEqual({})
  expect(store.get(agentsViewAtom)).toEqual({ kind: 'home' })
  expect(store.get(appModeAtom)).toBe('documents')
  expect(focused).not.toHaveBeenCalled()
  unregister()
})

test('a document open makes an older attach failure stale', async () => {
  const rejected = deferred<{ ok: true; terminalId: string }>()
  open.mockReturnValueOnce(rejected.promise)
  const store = storeWith([session({ id: 'aaaaaaaa' })])
  const opening = store.set(openSessionAtom, 'aaaaaaaa')

  store.set(openDocumentAtom, 'notes/newer.md')
  rejected.reject(new Error('stale attach rejection'))

  await expect(opening).resolves.toEqual({ ok: true })
  expect(store.get(openDocumentRequestAtom)).toMatchObject({ path: 'notes/newer.md' })
  expect(store.get(viewTerminalsAtom)).toEqual({})
  expect(store.get(appModeAtom)).toBe('documents')
})

test('a newer click reusing a terminal invalidates an older pending attach', async () => {
  const attach = deferred<{ ok: true; terminalId: string }>()
  open.mockReturnValueOnce(attach.promise)
  const store = storeWith([session({ id: 'aaaaaaaa' })])
  const older = store.set(openSessionAtom, 'aaaaaaaa')

  store.set(agentTerminalsAtom, [terminal('reused', 'aaaaaaaa')])
  await expect(store.set(openSessionAtom, 'aaaaaaaa')).resolves.toEqual({ ok: true })
  attach.resolve({ ok: true, terminalId: 'late-attach' })
  await older

  expect(store.get(viewTerminalsAtom)).toEqual({ aaaaaaaa: 'reused' })
})

test('a stale refused attach is ignored but the latest failure is preserved', async () => {
  const refused = deferred<{ ok: false; message: string }>()
  open.mockReturnValueOnce(refused.promise)
  const store = storeWith([session({ id: 'aaaaaaaa' })])
  const stale = store.set(openSessionAtom, 'aaaaaaaa')
  store.set(activeRemoteAtom, 'o/other')
  refused.resolve({ ok: false, message: 'stale refusal' })
  await expect(stale).resolves.toEqual({ ok: true })

  store.set(activeRemoteAtom, 'o/vault')
  open.mockResolvedValueOnce({ ok: false, message: 'current refusal' })
  await expect(store.set(openSessionAtom, 'aaaaaaaa')).resolves.toEqual({
    ok: false,
    message: 'current refusal',
  })
})

test('a stale rejected attach is ignored but the latest rejection propagates', async () => {
  const rejected = deferred<{ ok: true; terminalId: string }>()
  open.mockReturnValueOnce(rejected.promise)
  const store = storeWith([session({ id: 'aaaaaaaa' })])
  const stale = store.set(openSessionAtom, 'aaaaaaaa')
  store.set(activeRemoteAtom, 'o/other')
  rejected.reject(new Error('stale rejection'))
  await expect(stale).resolves.toEqual({ ok: true })

  store.set(activeRemoteAtom, 'o/vault')
  open.mockRejectedValueOnce(new Error('current rejection'))
  await expect(store.set(openSessionAtom, 'aaaaaaaa')).rejects.toThrow('current rejection')
})

test('an ask goes to main unsent, and its window comes forward with the keyboard', async () => {
  const store = storeWith([session({ id: 'aaaaaaaa' })])
  const focus = vi.fn()
  const write = vi.fn()
  const unregister = registerSessionTerminal('sent', { focus, write })

  const res = await store.set(sendToAgentAtom, { text: 'look at this', target: 'aaaaaaaa' })

  expect(res).toEqual({ ok: true })
  expect(send).toHaveBeenCalledWith({
    text: 'look at this',
    target: 'aaaaaaaa',
    cols: 80,
    rows: 24,
  })
  expect(store.get(agentsViewAtom)).toEqual({ kind: 'session', id: 'aaaaaaaa' })
  expect(store.get(agentsSelectionAtom)).toEqual({ owner: 'agent', id: 'session:aaaaaaaa' })
  expect(store.get(viewTerminalsAtom)).toEqual({ aaaaaaaa: 'sent' })
  expect(shown(store)).toBeNull()
  expect(store.get(surfaceTabIdsAtom('agent'))).toHaveLength(0)
  expect(focus).toHaveBeenCalled()
  receivePtyData({ id: 'sent', data: 'Ask response' })
  expect(write).toHaveBeenCalledWith('Ask response')
  unregister()
})

test('an existing session tab keeps its canonical terminal when another window is returned', async () => {
  const store = storeWith([session({ id: 'aaaaaaaa' })], [terminal('t-session', 'aaaaaaaa')])
  store.set(viewTerminalsAtom, { aaaaaaaa: 't-session' })
  const focusCanonical = vi.fn()
  const focusReturned = vi.fn()
  const unregisterCanonical = registerSessionTerminal('t-session', {
    focus: focusCanonical,
    write: () => {},
  })
  const unregisterReturned = registerSessionTerminal('sent', {
    focus: focusReturned,
    write: () => {},
  })

  await store.set(sendToAgentAtom, { text: 'look at this', target: 'aaaaaaaa' })

  expect(store.get(agentsViewAtom)).toEqual({ kind: 'session', id: 'aaaaaaaa' })
  expect(store.get(agentsSelectionAtom)).toEqual({ owner: 'agent', id: 'session:aaaaaaaa' })
  expect(store.get(viewTerminalsAtom)).toEqual({ aaaaaaaa: 't-session' })
  expect(focusCanonical).toHaveBeenCalled()
  expect(focusReturned).not.toHaveBeenCalled()
  unregisterCanonical()
  unregisterReturned()
})

test('a refused ask says why and opens nothing, so the sender keeps the text', async () => {
  send.mockResolvedValue({ ok: false, message: 'That session has ended. Pick another one.' })
  const store = storeWith()

  const res = await store.set(sendToAgentAtom, { text: 'x', target: 'aaaaaaaa' })

  expect(res).toEqual({ ok: false, message: 'That session has ended. Pick another one.' })
  expect(shown(store)).toBeNull()
})

test.each([
  { text: 'Help' },
  { text: '', context: [{ kind: 'app' as const, name: 'Board', path: 'apps/board' }] },
])('starting a conversation returns start failures silently: $text', async (conversation) => {
  const failure = { ok: false as const, message: 'Unavailable.' }
  start.mockResolvedValueOnce(failure)
  const errorToast = vi.spyOn(toast, 'error')
  const store = storeWith()

  await expect(
    store.set(startConversationViewAtom, { text: '', ...conversation }),
  ).resolves.toEqual(failure)

  expect(errorToast).not.toHaveBeenCalled()
  errorToast.mockRestore()
})

test('direct session starts still notify when the provider refuses', async () => {
  start.mockResolvedValueOnce({ ok: false, message: 'Unavailable.' })
  const errorToast = vi.spyOn(toast, 'error')
  errorToast.mockClear()
  const store = storeWith()

  await expect(store.set(startViewSessionAtom, {})).resolves.toEqual({
    ok: false,
    message: 'Unavailable.',
  })

  expect(errorToast).toHaveBeenCalledTimes(1)
  errorToast.mockRestore()
})

test('starting a session opens its window', async () => {
  const store = storeWith()
  await store.set(startSessionAtom, { name: 'Tidy' })

  expect(start).toHaveBeenCalledWith({ name: 'Tidy', cols: 80, rows: 24 })
  expect(store.get(viewTerminalsAtom)).toEqual({ p0123456789ab: 'started' })
  expect(store.get(agentsViewAtom)).toEqual({ kind: 'session', id: 'p0123456789ab' })
  expect(store.get(agentsSelectionAtom)).toEqual({ owner: 'agent', id: 'session:p0123456789ab' })
  expect(store.get(surfaceTabIdsAtom('agent'))).toHaveLength(0)
  expect(shown(store)).toBeNull()
})

test('a start names an agent only when one was picked for new sessions', async () => {
  const store = storeWith()
  store.set(pickedProviderAtom, 'codex')
  await store.set(startSessionAtom, { name: 'Tidy' })

  expect(start).toHaveBeenLastCalledWith({ name: 'Tidy', provider: 'codex', cols: 80, rows: 24 })
})

test('a start completing after an A-B-A vault switch is stopped and never lands', async () => {
  const started = deferred<{
    ok: true
    sessionId: string
    terminalId: string
  }>()
  start.mockReturnValueOnce(started.promise)
  const store = storeWith()
  const opening = store.set(startSessionAtom, { name: 'Catch-up' })

  store.set(activeRemoteAtom, 'o/other')
  store.set(activeRemoteAtom, 'o/vault')
  started.resolve({ ok: true, sessionId: 'p0123456789ab', terminalId: 'stale-terminal' })

  await expect(opening).resolves.toEqual({
    ok: false,
    message: 'The vault changed before the session opened.',
  })
  expect(stop).toHaveBeenCalledWith('p0123456789ab')
  expect(store.get(viewTerminalsAtom)).toEqual({})
  expect(store.get(agentsViewAtom)).toEqual({ kind: 'home' })
})

test('a failed stale-session cleanup is reported without landing its terminal', async () => {
  const started = deferred<{
    ok: true
    sessionId: string
    terminalId: string
  }>()
  start.mockReturnValueOnce(started.promise)
  stop.mockRejectedValueOnce(new Error('cleanup refused'))
  const store = storeWith()
  const opening = store.set(startSessionAtom, { name: 'Catch-up' })

  store.set(activeRemoteAtom, 'o/other')
  started.resolve({ ok: true, sessionId: 'p0123456789ab', terminalId: 'stale-terminal' })

  await expect(opening).resolves.toEqual({
    ok: false,
    message:
      'Cleanup unconfirmed: the vault changed and session p0123456789ab may still be running. cleanup refused',
    cleanupUnconfirmed: true,
    sessionId: 'p0123456789ab',
  })
  expect(store.get(viewTerminalsAtom)).toEqual({})
  expect(store.get(agentsViewAtom)).toEqual({ kind: 'home' })
})

test('a resolved stale-session stop refusal remains unconfirmed', async () => {
  const started = deferred<{
    ok: true
    sessionId: string
    terminalId: string
  }>()
  start.mockReturnValueOnce(started.promise)
  const store = storeWith()
  const opening = store.set(startSessionAtom, { name: 'Catch-up' })

  store.set(activeRemoteAtom, 'o/other')
  stop.mockResolvedValueOnce({ ok: false, message: 'cleanup refused' })
  started.resolve({ ok: true, sessionId: 'p0123456789ab', terminalId: 'stale-terminal' })

  await expect(opening).resolves.toMatchObject({
    ok: false,
    cleanupUnconfirmed: true,
    sessionId: 'p0123456789ab',
  })
  expect(store.get(viewTerminalsAtom)).toEqual({})
})

test('stop goes to main and answers what it said', async () => {
  const store = storeWith([session({ id: 'aaaaaaaa' })])
  expect(await store.set(stopSessionAtom, 'aaaaaaaa')).toEqual({ ok: true })
  expect(stop).toHaveBeenCalledWith('aaaaaaaa')
})

test('duplicate opens the copy in its provider-marked session tab', async () => {
  const copiedId = 'p0123456789ab'
  duplicate.mockResolvedValueOnce({ ok: true, sessionId: copiedId, terminalId: 'copied' })
  const store = storeWith([session({ id: 'aaaaaaaa', provider: 'pi' })])

  await store.set(duplicateSessionAtom, 'aaaaaaaa')

  expect(shown(store)).toBeNull()
  expect(store.get(surfaceTabIdsAtom('agent'))).toHaveLength(0)
  expect(store.get(appModeAtom)).toBe('agents')
  expect(store.get(agentsViewAtom)).toEqual({ kind: 'session', id: copiedId })
  expect(store.get(viewTerminalsAtom)[copiedId]).toBe('copied')
})

test('a failed duplicate leaves the current session view alone', async () => {
  duplicate.mockResolvedValueOnce({ ok: false, message: 'That session cannot be duplicated.' })
  const store = storeWith([session({ id: 'aaaaaaaa', provider: 'pi' })])
  store.set(appModeAtom, 'agents')
  store.set(agentsViewAtom, { kind: 'session', id: 'aaaaaaaa' })

  expect(await store.set(duplicateSessionAtom, 'aaaaaaaa')).toEqual({
    ok: false,
    message: 'That session cannot be duplicated.',
  })
  expect(store.get(agentsViewAtom)).toEqual({ kind: 'session', id: 'aaaaaaaa' })
  expect(store.get(viewTerminalsAtom)).toEqual({})
  expect(store.get(surfaceTabIdsAtom('agent'))).toHaveLength(0)
})

test('an ask may go to any live session not waiting on a question of its own', () => {
  const store = storeWith([
    session({ id: 'a', name: 'one' }),
    session({ id: 'b', name: 'two', state: 'needs-you' }),
    session({ id: 'c', name: 'three', state: 'working' }),
  ])
  expect(store.get(askTargetsAtom)).toEqual([
    { id: 'a', name: 'one' },
    { id: 'c', name: 'three' },
  ])
})

test('the default target is the session the showing tab was opened for', () => {
  const store = storeWith(
    [session({ id: 'a' }), session({ id: 'b' })],
    [terminal('t-a', 'a'), terminal('t-b', 'b')],
  )
  store.set(openSurfaceAtom, 'agent', 't-a')
  expect(store.get(defaultAgentTargetAtom)).toBe('a')
})

test('the default target is a new session when there is none, or it needs you', () => {
  expect(storeWith().get(defaultAgentTargetAtom)).toBe('new')
  const waiting = storeWith([session({ id: 'a', state: 'needs-you' })], [terminal('t-a', 'a')])
  waiting.set(openSurfaceAtom, 'agent', 't-a')
  expect(waiting.get(defaultAgentTargetAtom)).toBe('new')
})

test('a list tab has no session of its own, so the default falls back to the last one opened', () => {
  const store = storeWith([session({ id: 'a' })], [terminal('t-a', 'a'), terminal('t-list', null)])
  store.set(openSurfaceAtom, 'agent', 't-list')
  expect(store.get(defaultAgentTargetAtom)).toBe('a')
})

test('closing a session tab in the strip detaches its terminal', async () => {
  closeTabs.mockImplementation((remote, { targets }) =>
    createAgentTabClose({
      enabled: () => false,
      sessions: () => [{ id: 'a' }],
      terminals: () => [{ id: 't-a', launchedFor: 'a' }],
      stop,
      detach: async (id) => {
        detach(remote, id)
      },
    })(targets),
  )
  const store = storeWith([session({ id: 'a' })], [terminal('t-a', 'a')])
  const stopVault = agentVault('o/vault', store)
  store.set(openSurfaceAtom, 'agent', 't-a')

  store.set(closeSurfaceTabAtom, 'agent', 't-a')

  await vi.waitFor(() => expect(detach).toHaveBeenCalledWith('o/vault', 't-a'))
  expect(stop).not.toHaveBeenCalled()
  stopVault()
})

test('switching vaults detaches none of the old vault’s terminals', () => {
  const store = storeWith([session({ id: 'a' })], [terminal('t-a', 'a')])
  const stopVault = agentVault('o/vault', store)
  store.set(openSurfaceAtom, 'agent', 't-a')

  store.set(activeRemoteAtom, 'o/other')
  stopVault()

  expect(detach).not.toHaveBeenCalled()
  expect(closeTabs).not.toHaveBeenCalled()
  store.set(activeRemoteAtom, 'o/vault')
  expect(store.get(surfaceTabIdsAtom('agent'))).toEqual(['t-a'])
})

test('a terminal that left main’s authoritative lists takes its tab out of the strip', () => {
  const store = storeWith([session({ id: 'a' })], [terminal('t-a', 'a'), terminal('t-b', null)])
  const stopVault = agentVault('o/vault', store)
  store.set(openSurfaceAtom, 'agent', 't-a')
  store.set(openSurfaceAtom, 'agent', 't-b')

  agentEvents.sessions!({ remote: 'o/vault', payload: [session({ id: 'a' })] }, store)
  agentEvents.terminals!({ remote: 'o/vault', payload: [terminal('t-b', null)] }, store)

  expect(store.get(surfaceTabIdsAtom('agent'))).toEqual(['t-b'])
  stopVault()
})

test('restored terminal tabs survive partial hydration and reconcile once both lists are authoritative', () => {
  const store = storeWith()
  store.set(openSurfaceAtom, 'agent', 'restored')
  const stopVault = agentVault('o/vault', store)
  agentEvents.terminals!({ remote: 'o/vault', payload: [] }, store)
  expect(store.get(surfaceTabIdsAtom('agent'))).toEqual(['restored'])
  agentEvents.terminals!({ remote: 'o/vault', payload: [terminal('restored', 'a')] }, store)
  expect(store.get(surfaceTabIdsAtom('agent'))).toEqual(['restored'])
  agentEvents.sessions!({ remote: 'o/vault', payload: [session({ id: 'a' })] }, store)
  expect(store.get(surfaceTabIdsAtom('agent'))).toEqual(['restored'])
  agentEvents.terminals!({ remote: 'o/vault', payload: [] }, store)
  expect(store.get(surfaceTabIdsAtom('agent'))).toEqual([])
  stopVault()
})
