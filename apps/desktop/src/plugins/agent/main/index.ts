import { randomUUID } from 'node:crypto'
import { copyFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  cap,
  jsonFileStore,
  nodeFallbackDir,
  readDefaultAgent,
  stateFileStore,
  readVaultSettings,
  resolveBin,
  runGit,
  type MainPlugin,
} from '../../../main/plugin-api'
import { AGENT_INFO } from '../info'
import { agentConfigDir } from './claude/config-dir'
import { claudeDoctor } from './claude/doctor'
import { wiredHook, wiredHookParams } from './claude/wired-hook'
import { claudeProvider } from './claude'
import { holiExecutable, resolveClaudeBin } from './claude/cli'
import { agentToolGates, claudeSeed } from './claude/seed'
import { codexProvider, resolveCodexBin } from './codex'
import { piCommand, piProvider } from './pi'
import { askFirstFor, type AskFirst } from './pi/ask-first'
import { createPiBackground } from './pi/background'
import { harnessCapabilities } from './harness/capabilities'
import { isIntegration, parseHarnessFile } from './harness/record'
import { acquireHarnessRegistry, withPreset } from './harness/registry'
import { installSignalCommand, registerSignalRoute } from './harness/signal'
import { agentCapabilities, AGENT_NAMESPACES, type AgentHistory } from './host/capabilities'
import { bounded } from './host/bounded'
import { openPastStore } from './host/past-store'
import { createPtySessions, PTY_SESSION_ID, type HistoryGap } from './host/pty-sessions'
import { reportUnsavedHistory } from './inbox/unsaved-history'
import { createFencedSessions, recoverFencedScratch } from './host/fenced'
import { activationOwnership } from './host/ownership'
import { withPtyOwnership } from './host/pty'
import { agentScratchRoots } from './host/scratch-roots'
import { createJobs } from './host/jobs'
import { createAgentSessions } from './host/sessions'
import { createAgentTerminals } from './host/terminals'
import { createManagedTurnBrackets } from './host/turn-coordinator'
import { openTurnLog } from './host/turn-log'
import { createSessionLog } from './host/session-log'
import { worktreeEnd } from './host/worktree-end'
import { parseStartedFor } from './host/one-session'
import { inboxCapabilities } from './inbox/capabilities'
import { createInbox } from './inbox/inbox'
import { mentionNotice } from './inbox/mentions'
import { watchNeedsYou } from './inbox/needs-you'
import { INBOX_FILE, parseInbox } from './inbox/rules'
import { sweepAgentMemory, SWEEP_EVERY_MS } from './memory/sweep'
import { reconcileMemoryOverviewHook } from './memory/overview-hook'
import { reconcileNewFilesNote } from './memory/new-files-note'
import type { SessionSummary } from './claude/listing'
import { createAgentProbeOwner } from './probe-owner'
import { hasBackground } from './provider'
import { versionCapabilities } from './version'
import { resolveMergeConflicts } from './merge-conflicts'

export const agentMain: MainPlugin = {
  info: AGENT_INFO,
  toolGates: agentToolGates,
  seed: claudeSeed,
  async activate(ctx) {
    const { app, nativeTheme } = await import('electron')
    if (ctx.activationSignal.aborted)
      throw new Error(`agent activation for ${ctx.remote} was cancelled`)
    const vault = { remote: ctx.remote, root: ctx.root }
    const scratchRoots = await agentScratchRoots(ctx.userData, vault)
    const ownership = activationOwnership(ctx.userData, vault, ctx.activationSignal)
    if (ownership) {
      ownership.recover('pty')
      ownership.recover('pi')
      recoverFencedScratch(ownership, scratchRoots.fenced)
    }
    const harnessFile = join(ctx.userData, 'agent-harnesses.json')
    const harnesses = await acquireHarnessRegistry(resolve(harnessFile), {
      store: jsonFileStore(harnessFile, parseHarnessFile, { guard: false }),
      keepBad: () =>
        copyFile(harnessFile, `${harnessFile}.bad`).catch((err: NodeJS.ErrnoException) => {
          if (err.code !== 'ENOENT') throw err
        }),
      bins: {
        claude: () => resolveClaudeBin(),
        codex: () => resolveCodexBin(),
        pi: () => resolveBin('pi'),
      },
      builtIns: {
        claude: (current, bin) =>
          withPreset(
            claudeProvider({
              userData: ctx.userData,
              holiBin: () => holiExecutable(ctx.binDir()),
              systemPrefersDark: () => nativeTheme.shouldUseDarkColors,
              resolveBin: bin,
            }),
            current,
          ),
        codex: (current, bin) =>
          withPreset(codexProvider({ resolveBin: bin, env: () => current().env ?? {} }), current),
        pi: (current, bin) =>
          withPreset(
            piProvider({
              resolveBin: bin,
              env: () => current().env ?? {},
              askFirst: (session) => askFirst(session),
            }),
            current,
          ),
      },
    })
    let askFirst: (session: string) => AskFirst | undefined = () => undefined
    let started: ReturnType<typeof createAgentSessions> | undefined
    const ownedWork = new Set<Promise<unknown>>()
    const ownedFailures: unknown[] = []
    const trackOwned = <T>(work: Promise<T>): Promise<T> => {
      ownedWork.add(work)
      void work.then(
        () => ownedWork.delete(work),
        (error: unknown) => {
          ownedFailures.push(error)
          ownedWork.delete(work)
        },
      )
      return work
    }
    const drainOwned = async (): Promise<void> => {
      while (ownedWork.size > 0) await Promise.allSettled([...ownedWork])
      if (ownedFailures.length > 0)
        throw new AggregateError(ownedFailures.splice(0), 'agent callbacks failed to drain')
    }
    const joinOwned = <T>(work: Promise<T>): Promise<T> => {
      const settled = work.then(
        () => {},
        () => {},
      )
      ownedWork.add(settled)
      void settled.then(() => ownedWork.delete(settled))
      return work
    }
    const admitMutation =
      (track: <T>(work: Promise<T>) => Promise<T>) =>
      <T>(work: () => Promise<T>): Promise<T> => {
        if (ctx.activationSignal.aborted)
          return Promise.reject(new Error(`agent activation for ${ctx.remote} was cancelled`))
        return track(work())
      }
    const trackMutation = admitMutation(trackOwned)
    const trackNotice = admitMutation(joinOwned)
    const probes = createAgentProbeOwner(ctx.activationSignal)
    const activationOwners: Array<() => unknown | Promise<unknown>> = [
      probes.stop,
      () => harnesses.dispose(),
      () => drainOwned(),
    ]
    const assertActive = (): void => {
      if (ctx.activationSignal.aborted)
        throw new Error(`agent activation for ${ctx.remote} was cancelled`)
    }
    try {
      let memorySync = Promise.resolve()
      let memoryQueued = false
      const syncMemory = (): Promise<void> => {
        if (memoryQueued) return memorySync
        memoryQueued = true
        memorySync = memorySync
          .then(async () => {
            memoryQueued = false
            if (ctx.activationSignal.aborted) return
            await reconcileNewFilesNote(ctx.root, {
              active: () => !ctx.activationSignal.aborted,
            }).catch((error: unknown) => console.error('[agent] new files note:', error))
            if (ctx.activationSignal.aborted) return
            const enabled = (await readVaultSettings(ctx.root)).agentMemory
            if (ctx.activationSignal.aborted) return
            await reconcileMemoryOverviewHook(
              ctx.root,
              enabled,
              () => !ctx.activationSignal.aborted,
            )
          })
          .catch((error: unknown) => console.error('[agent] memory overview:', error))
        return memorySync
      }
      await syncMemory()
      assertActive()
      const unmemory = ctx.onSnapshot(() => {
        void syncMemory()
      })
      activationOwners.push(unmemory, () => memorySync)
      const providers = (): ReturnType<typeof harnesses.providers> => harnesses.providers()
      const claude = providers().find(hasBackground)!
      const unaskedBinDir = await ctx.unaskedBinDir()
      assertActive()
      for (const dir of [ctx.binDir(), unaskedBinDir]) {
        await installSignalCommand(dir).catch((err: unknown) =>
          console.error('[agent] holi-signal:', err),
        )
      }
      assertActive()
      askFirst = (session) => {
        try {
          return askFirstFor(ctx, unaskedBinDir, () =>
            own.some(({ id, closed }) => id === session && closed !== true),
          )
        } catch (error) {
          console.error('[agent] pi question:', error)
          return undefined
        }
      }
      const terminals = createAgentTerminals({
        activationSignal: ctx.activationSignal,
        emit(remote, name, payload, deliveryGuard) {
          if (!ctx.activationSignal.aborted) ctx.emit(remote, name, payload, deliveryGuard)
        },
      })
      const displayedLease = (): (() => boolean) => ctx.presentationLease()
      if (ownership) {
        const open = terminals.open
        terminals.open = (args) =>
          withPtyOwnership(
            {
              cwd: args.cwd,
              allocate: (proof) => ownership.allocate('pty', args.attach ?? randomUUID(), proof),
            },
            () => open(args),
          )
      }
      activationOwners.push(() => terminals.closeAll())
      const sessionLog = createSessionLog(ctx.log)
      const liveRemote = (): string | null => ctx.remote

      let background: SessionSummary[] = []
      let backgroundPast: SessionSummary[] = []
      let piSessions: SessionSummary[] = []
      let own: SessionSummary[] = []
      let ownPast: SessionSummary[] = []
      let ownPastGap: HistoryGap | null = null
      let jobRows: SessionSummary[] = []
      const pushHistory = (): void => {
        void trackOwned(
          (async () => {
            if (ctx.activationSignal.aborted || !(await readVaultSettings(ctx.root)).agentHistory)
              return
            if (!ctx.activationSignal.aborted)
              ctx.emit(ctx.remote, 'history', {
                sessions: [...backgroundPast, ...ownPast],
                gap: ownPastGap,
              } satisfies AgentHistory)
          })(),
        ).catch((error: unknown) => console.error('[agent] history:', error))
      }
      const pushSessions = (): void => {
        if (ctx.activationSignal.aborted) return
        const all = [...background, ...piSessions, ...own, ...jobRows]
        ctx.emit(ctx.remote, 'sessions', all)
        ctx.publish('sessions', all)
        sessionLog.sessions(all)
      }

      const managedTurns = createManagedTurnBrackets()
      const sessions = createAgentSessions({
        activationSignal: ctx.activationSignal,
        emit: (remote, name, payload) => {
          if (name === 'history' && remote === ctx.remote) {
            backgroundPast = payload as SessionSummary[]
            pushHistory()
            return
          }
          if (name !== 'sessions') return ctx.emit(remote, name, payload)
          background = payload as SessionSummary[]
          pushSessions()
        },
        publish: (name, payload) => {
          if (ctx.activationSignal.aborted || name !== 'turn-end') return
          ctx.publish(name, payload)
          sessionLog.turnEnd((payload as { id: string }).id)
        },
        provider: claude,
        terminals,
        binDir: ctx.binDir,
        turnLogFor: openTurnLog,
        snapshot: worktreeEnd,
        mergeIdentity: async (merge) => {
          const last = (await startedFor.read())[ctx.remote]
          return {
            resolver: last && last.work === merge ? last.session : undefined,
            name: (session) =>
              [...background, ...piSessions, ...own, ...jobRows].find((row) => row.id === session)
                ?.name || session,
          }
        },
      })
      started = sessions
      activationOwners.push(() => sessions.leave({ stopSessions: false }))
      await sessions.ensure({ ...ctx, claimManagedTurn: managedTurns.claimManagedTurn })
      assertActive()
      let settingsRefresh = Promise.resolve()
      const unrefresh = ctx.onSnapshot(() => {
        settingsRefresh = settingsRefresh
          .then(async () => {
            if (!ctx.activationSignal.aborted)
              await claude.refresh?.({ remote: ctx.remote, root: ctx.root })
          })
          .catch((error: unknown) => console.error('[agent] settings:', error))
      })
      activationOwners.push(unrefresh, () => settingsRefresh)
      const piRuns = piCommand({
        resolveBin: () => harnesses.resolve('pi'),
        env: () => harnesses.get('pi')?.env ?? {},
      })
      const pi = createPiBackground({
        bin: piRuns.bin,
        env: piRuns.env,
        binDir: () => unaskedBinDir,
        activationSignal: ctx.activationSignal,
        ...(ownership && { allocateOwnership: (id, proof) => ownership.allocate('pi', id, proof) }),
        bracket: (id, edge) => sessions.bracket(id, edge),
        beginManagedTurn: (id: string) => managedTurns.begin(id, sessions.bracket),
        changed: () => {
          piSessions = pi.sessions()
          pushSessions()
        },
      })
      pi.setVault(ctx.remote, ctx.root)
      activationOwners.push(() => pi.leave())
      const inbox = createInbox({
        store: stateFileStore(ctx.root, INBOX_FILE, parseInbox),
        enabled: async () => (await readVaultSettings(ctx.root)).agentInbox,
        notify: (notice) => {
          if (!ctx.activationSignal.aborted) return ctx.notify(notice)
          return false
        },
        changed: (view) => {
          if (!ctx.activationSignal.aborted) ctx.emit(ctx.remote, 'inbox', view)
        },
      })
      const startedFor = jsonFileStore(
        join(ctx.userData, 'agent-started-for.json'),
        parseStartedFor,
      )
      const ptySessions = createPtySessions({
        vault: { remote: ctx.remote, root: ctx.root },
        activationSignal: ctx.activationSignal,
        past: openPastStore(ctx.userData, ctx.remote),
        providers,
        terminals,
        bracket: (id, edge) => sessions.bracket(id, edge),
        protectPtyTurn: sessions.protectPtyTurn,
        binDir: (provider) => (provider.capabilities.asksFirst ? ctx.binDir() : unaskedBinDir),
        onChange: (list) => {
          own = list
          pushSessions()
        },
        onPast: (list, gap) => {
          ownPast = list
          ownPastGap = gap
          void pushHistory()
        },
      })
      const leavePtySessions = async (): Promise<void> => {
        const unsaved = await ptySessions.leave()
        if (unsaved !== null) await reportUnsavedHistory(unsaved, inbox)
      }
      activationOwners.push(leavePtySessions)
      ownPast = await ptySessions.past()
      ownPastGap = ptySessions.pastGap()
      assertActive()
      pushHistory()
      assertActive()
      const jobs = createJobs({
        vault,
        scratchRoot: scratchRoots.jobs,
        ...(ownership && { ownership }),
        activationSignal: ctx.activationSignal,
        bracket: sessions.bracket,
        ...(process.platform !== 'win32' && {
          beginManagedTurn: (id: string) => managedTurns.begin(id, sessions.bracket),
        }),
        onChange: (list) => {
          jobRows = list
          pushSessions()
        },
      })
      activationOwners.push(() => jobs.leave())
      const fenced = createFencedSessions({
        vault,
        scratchRoot: scratchRoots.fenced,
        ...(ownership && { ownership }),
        own: ptySessions,
        activationSignal: ctx.activationSignal,
        copyBack: jobs.copyBack,
      })
      activationOwners.unshift(
        () => terminals.joinFailedStarts(),
        () => fenced.closing(),
      )
      activationOwners.push(() => fenced.leave())
      const unproviders = harnesses.subscribe(() => ctx.emit(ctx.remote, 'providers', null))
      activationOwners.push(() => unproviders())
      assertActive()
      const acceptsSettings = claudeDoctor({
        resolveBin: () => harnesses.resolve('claude'),
        nodeDir: () => nodeFallbackDir(ctx.binDir()),
      })
      ctx.register(AGENT_NAMESPACES, {
        'agent.merge': {
          doors: ['ui'],
          params: (input) => {
            if (
              typeof input !== 'object' ||
              input === null ||
              Array.isArray(input) ||
              typeof (input as { text?: unknown }).text !== 'string'
            )
              throw new Error('Expected merge text.')
            if (Buffer.byteLength((input as { text: string }).text, 'utf8') > 256 * 1024)
              throw new Error('Merge input is too large.')
            return { text: (input as { text: string }).text }
          },
          run: (_capabilityCtx, { text }) => resolveMergeConflicts(ctx, text),
        },
        'agent.wiredHook': cap({
          doors: ['ui'],
          params: wiredHookParams,
          run: (_capabilityCtx, hook) =>
            wiredHook(
              ctx.root,
              {
                holi: agentConfigDir(ctx.userData, ctx.remote),
                person: process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'),
              },
              hook,
              (file, text) => probes.run(() => acceptsSettings(file, text)),
            ),
        }),
        ...agentCapabilities({
          sessions: started,
          own: ptySessions,
          jobs,
          fenced,
          startedFor: {
            read: async () => (await startedFor.read())[ctx.remote] ?? null,
            write: async (started) => {
              await startedFor.update((all) => ({ ...all, [ctx.remote]: started }))
            },
          },
          providers,
          terminals,
          presentationLease: displayedLease,
          liveRemote,
          commitNow: () => ctx.commitNow(),
          trackMutation,
          captureFinalization: () => ctx.captureFinalization(),
          pi,
          defaultProvider: () => readDefaultAgent(ctx.root),
          agentHistoryEnabled: async () => (await readVaultSettings(ctx.root)).agentHistory,
          killAgentSessionWhenClosing: async () =>
            (await readVaultSettings(ctx.root)).killAgentSessionWhenClosing,
        }),
        ...inboxCapabilities({ inbox, liveRemote, trackMutation: trackNotice }),
        ...harnessCapabilities({
          registry: harnesses,
          probes,
          file: harnessFile,
          root: () => ctx.root,
          changed: () => ctx.emit(ctx.remote, 'providers', null),
        }),
        ...versionCapabilities({ holi: app.getVersion(), probes }),
      })
      const unwatchNeedsYou = watchNeedsYou({
        sessions: started,
        focused: () => ctx.focused(),
        told: async () => (await inbox.view()).entries.flatMap((e) => e.session ?? []),
        raise: (notice) => inbox.raise(notice),
        log: (msg) => console.error(`[agent] ${msg}`),
      })
      let needsYouStop: Promise<void> | undefined
      const stopNeedsYou = (): Promise<void> => (needsYouStop ??= unwatchNeedsYou())
      const revokeNeedsYou = (): void => {
        void stopNeedsYou()
      }
      ctx.activationSignal.addEventListener('abort', revokeNeedsYou, { once: true })
      activationOwners.push(async () => {
        ctx.activationSignal.removeEventListener('abort', revokeNeedsYou)
        await stopNeedsYou()
      })
      const unmention = ctx.onMention((mention) => {
        if (ctx.activationSignal.aborted) return
        void joinOwned(inbox.raise(mentionNotice(mention))).catch((err: unknown) =>
          console.error('[agent] mention:', err),
        )
      })
      activationOwners.push(() => unmention())
      ctx.on(
        'pty-write',
        (_remote, payload) => {
          const lease = displayedLease()
          if (ctx.activationSignal.aborted || !lease()) return
          const p = payload as { id?: unknown; data?: unknown }
          if (typeof p?.id === 'string' && typeof p.data === 'string')
            terminals.write(p.id, p.data, lease)
        },
        () => ctx.presentationLease(),
      )
      ctx.on(
        'pty-resize',
        (_remote, payload) => {
          const lease = displayedLease()
          if (ctx.activationSignal.aborted || !lease()) return
          const p = payload as { id?: unknown; cols?: unknown; rows?: unknown }
          if (
            typeof p?.id === 'string' &&
            typeof p.cols === 'number' &&
            typeof p.rows === 'number'
          ) {
            terminals.resize(p.id, p.cols, p.rows, lease)
          }
        },
        () => ctx.presentationLease(),
      )
      ctx.on(
        'pty-appearance',
        (_remote, payload) => {
          const lease = displayedLease()
          if (ctx.activationSignal.aborted || !lease()) return
          const p = payload as { id?: unknown; appearance?: unknown }
          if (typeof p?.id === 'string') terminals.setAppearance(p.id, p.appearance, lease)
        },
        () => ctx.presentationLease(),
      )
      for (const p of providers().filter((x) => x.custom !== true)) {
        p.capabilities.turns?.routes(ctx, {
          onTurn: (remote, id, active, pending, pid) =>
            trackOwned(
              (async () => {
                if (ctx.activationSignal.aborted || remote !== ctx.remote) return null
                if (PTY_SESSION_ID.test(id)) {
                  if (p.id !== 'codex') ptySessions.noteTurn(id, active)
                  return null
                }
                const commit = await sessions.noteTurn(remote, id, active, pending, pid)
                if (commit === null) return null
                const tree = await runGit(ctx.root, [
                  'rev-parse',
                  '--verify',
                  `${commit}^{tree}`,
                ]).catch(() => null)
                return ctx.activationSignal.aborted ? null : tree
              })(),
            ),
          onAsked: (remote, id) => {
            if (!ctx.activationSignal.aborted) sessions.noteAsked(remote, id)
          },
          onStatus: (remote, id, status) => {
            if (!ctx.activationSignal.aborted) sessions.noteStatus(remote, id, status)
          },
          onSessionStart: (remote, id, generation, conversationId) => {
            if (ctx.activationSignal.aborted || remote !== ctx.remote) return
            if (ptySessions.bindConversation(p.id, id, generation, conversationId)) {
              return ptySessions.documentContext(p.id, id, generation, conversationId) ?? undefined
            }
          },
          onTurnComplete: (remote, id, generation, about) => {
            if (ctx.activationSignal.aborted || remote !== ctx.remote) return
            ptySessions.completeTurn(p.id, id, generation, about)
          },
          onConversation: (remote, id, about) => {
            if (!ctx.activationSignal.aborted && remote === ctx.remote && p.id !== 'codex')
              ptySessions.noteConversation(id, about)
          },
          onChannel: (remote, id, channel) => {
            if (!ctx.activationSignal.aborted) sessions.noteChannel(remote, id, channel)
          },
        })
      }
      const unsignal = registerSignalRoute(ctx, {
        onSignal: (remote, id, signal) => {
          if (ctx.activationSignal.aborted || remote !== ctx.remote) return
          const provider = ptySessions.providerOf(id)
          if (provider === null || isIntegration(provider)) return
          if (signal.kind === 'status') return ptySessions.noteStatus(id, signal)
          if (signal.conversationId !== undefined) {
            ptySessions.noteConversation(id, { conversationId: signal.conversationId })
          }
          ptySessions.noteTurn(id, false)
        },
      })
      activationOwners.push(() => unsignal())
      ctx.guardQuit(() => {
        const busy = [
          ...sessions.sessions(),
          ...pi.sessions(),
          ...ptySessions.sessions(),
          ...jobs.sessions(),
        ].filter((s) => s.state !== 'idle')
        if (busy.length === 0) return null
        const one = busy.length === 1
        return {
          message: one
            ? `Quit and stop ${busy[0]!.name}?`
            : `Quit and stop ${busy.length} sessions?`,
          detail: `${one ? 'Its' : 'Their'} current turn is cut short.`,
        }
      })
      let sweeping: Promise<unknown> = Promise.resolve()
      const sweep = (): void => {
        sweeping = sweeping.then(() =>
          sweepAgentMemory(ctx.root, new Date()).catch((err: unknown) =>
            console.error('[agent] memory sweep:', err),
          ),
        )
      }
      sweep()
      const sweepTimer = setInterval(sweep, SWEEP_EVERY_MS)
      sweepTimer.unref?.()
      activationOwners.push(
        () => clearInterval(sweepTimer),
        () => sweeping,
      )
      const unreport = ctx.onReport((report) => {
        if (ctx.activationSignal.aborted) return
        sessions.setFocus({
          focusedPath: report.focusedPath,
          selection: report.selection,
          openPaths: report.openPaths,
        })
      })
      activationOwners.push(() => unreport())
      return async () => {
        clearInterval(sweepTimer)
        unmemory()
        unrefresh()
        unsignal()
        unreport()
        unmention()
        unproviders()
        const failures: unknown[] = []
        for (const cleanup of [
          probes.stop,
          stopNeedsYou,
          () => sweeping,
          () => memorySync,
          () => settingsRefresh,
          () => terminals.joinFailedStarts(),
          () => fenced.closing(),
          leavePtySessions,
          () => pi.leave(),
          () => fenced.leave(),
          () => jobs.leave(),
          () => sessions.leave(),
          () => terminals.closeAll(),
          () => harnesses.dispose(),
          () => bounded(drainOwned(), 'Agent callbacks'),
        ]) {
          try {
            await cleanup()
          } catch (err) {
            failures.push(err)
          }
        }
        if (failures.length > 0) throw new AggregateError(failures, 'agent teardown failed')
      }
    } catch (err) {
      ctx.invalidateActivation()
      const failures: unknown[] = [err]
      for (const cleanup of activationOwners) {
        try {
          await cleanup()
        } catch (cleanupError) {
          failures.push(cleanupError)
        }
      }
      if (failures.length === 1) throw err
      const failure = new AggregateError(failures, 'agent activation failed')
      ctx.reportDrainFailure(failure)
      throw failure
    }
  },
}
