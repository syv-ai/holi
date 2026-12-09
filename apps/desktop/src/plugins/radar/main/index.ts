/**
 * Radar's main side (docs/features/radar.md): in the open vault, every
 * source on its own clock, triage and the connected-tools run as agent
 * sessions, the state on this machine, the ranked view sent to the window,
 * and the `radar.*` capabilities. Its skill is seeded into the agent's
 * `.claude/`.
 */
import { execFile } from 'node:child_process'
import { watch } from 'node:fs'
import { access, mkdir, readFile } from 'node:fs/promises'
import { homedir, hostname } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { pluginSettingValue, snapshotTasks, vaultRelPath } from '@holi/shared'
import {
  completionStatuses,
  lockPath,
  readVaultSettings,
  readVaultStatuses,
  resolveBin,
  runGit,
  toolPath,
  withFileLock,
  writeAtomic,
  type MainPlugin,
  type PluginCtx,
} from '../../../main/plugin-api'
import { RADAR_INFO } from '../info'
import { machineName } from '../shared/done-log'
import { PROJECTS_FILE, parseRadarConfig } from '../shared/projects'
import { dashTaskOf, wentOnCloses } from '../shared/progress'
import { viewItems } from '../shared/rank'
import { taskNotePrompt } from '../shared/task-note'
import { attentionReader } from './attention'
import { dashCollector, type RunDashctl } from './collectors/dash'
import { githubRepo } from './collectors/sessions'
import { discordCollector } from './collectors/discord'
import { githubBody, githubCollector } from './collectors/github'
import { calendarCollector, mailCollector } from './collectors/google'
import { contactFinder } from './contact'
import { mcpCollector } from './collectors/mcp'
import { sessionsCollector } from './collectors/sessions'
import { meetingsCollector, notesCollector, tasksCollector } from './collectors/vault'
import { RADAR_NAMESPACES, radarCapabilities } from './capabilities'
import { taskAdder, withFrontmatter } from './add-task'
import { caseFiles } from './case-files'
import { createConversations, lastTurns } from './conversations'
import { createKeeper } from './case-keeper'
import { createCurator } from './curator'
import { dashLauncher } from './dash-launch'
import { detailsReader } from './details'
import { doneLogWriter } from './done-log'
import { heardHook } from './heard-hook'
import { watchMail } from './mail-watch'
import { createRadar, type RadarPayload } from './radar'
import { radarSeed } from './seed'
import { secretFile } from './secret-file'
import { radarStore } from './store'
import { createTaskWriter } from './task-writer'
import { createTriage, type Launched } from './triage'
import { createFlows, flowWorld } from './workflows'
import { portProbe } from './ports'

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  )

/** Where Dash keeps the `dashctl` it writes on each start, else one on the
 *  PATH; null with no Dash on this machine. */
const DASHCTL = join(
  homedir(),
  'Library',
  'Application Support',
  'Dash',
  'control',
  'bin',
  'dashctl',
)

const runDashctl: RunDashctl = async (args) => {
  const bin = (await exists(DASHCTL)) ? DASHCTL : resolveBin('dashctl')
  if (bin === null) return null
  return new Promise((resolve, reject) => {
    execFile(
      bin,
      [...args],
      { timeout: 30_000, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, PATH: toolPath() } },
      (error, stdout, stderr) => {
        if (error !== null) reject(new Error(stderr.trim().split('\n')[0] || error.message))
        else resolve(stdout)
      },
    )
  })
}

/** This plugin's settings in the vault, read fresh each time. */
async function setting<T>(root: string, key: string): Promise<T> {
  const { pluginValues } = await readVaultSettings(root)
  return pluginSettingValue(pluginValues, RADAR_INFO, key) as T
}

async function activate(ctx: PluginCtx) {
  const { safeStorage } = await import('electron')
  const discordToken = secretFile(join(ctx.userData, 'radar-discord-token.enc'), safeStorage)
  const store = radarStore(ctx.root)
  const provider = async () => (await readVaultSettings(ctx.root)).agentProvider
  const launch = async (args: Record<string, unknown>) =>
    (await ctx.call('agent.launch', args)) as Launched
  const stop = (session: string) => ctx.call('agent.stop', { id: session })
  const log = (message: string) => ctx.log('warn', message)
  /** Where Claude Code writes its sessions' transcripts. */
  const projectsDir = join(homedir(), '.claude', 'projects')

  let snapshot: Parameters<Parameters<PluginCtx['onSnapshot']>[0]>[0] | null = null
  let viewer: string | null = null

  const vault = {
    root: ctx.root,
    snapshot: () => snapshot,
    statuses: () => readVaultStatuses(ctx.root),
    viewer: () => viewer,
  }

  // Forward-declared: the triage and the gateway tell Radar when they change.
  let radar: ReturnType<typeof createRadar> | null = null
  let heardTimer: ReturnType<typeof setTimeout> | null = null

  const triage = createTriage({
    store,
    launch,
    stop,
    provider,
    model: () => setting<string>(ctx.root, 'triageModel'),
    now: Date.now,
    changed: () => radar?.changed(),
    log,
  })

  const mcp = mcpCollector({
    provider,
    launch,
    stop,
    async config() {
      const path = (await setting<string>(ctx.root, 'mcpConfig')).trim()
      if (path === '' || !isAbsolute(path) || !(await exists(path))) return null
      return { path, allow: await setting<string[]>(ctx.root, 'mcpAllow') }
    },
  })

  const discord = discordCollector({
    token: () => discordToken.read(),
    userId: () => setting<string>(ctx.root, 'discordUserId'),
    channels: () => setting<string[]>(ctx.root, 'discordChannels'),
    fetch: (url, init) => fetch(url, init),
    heard: () => {
      if (heardTimer !== null) return
      heardTimer = setTimeout(() => {
        heardTimer = null
        void radar?.sweep('discord')
      }, 3_000)
    },
    log,
  })

  // The Stop hook's notes land here; the folder is what turns the hook on, so
  // it is made whether the hook is in yet or not.
  const heard = heardHook(
    join(homedir(), '.claude', 'settings.json'),
    join(ctx.userData, 'radar-heard'),
  )
  await mkdir(heard.spool, { recursive: true })
  const conversations = createConversations({
    store,
    projectsDir,
    hook: heard,
    git: (cwd, args) => runGit(cwd, args),
    exists,
    watch(dir, onChange) {
      try {
        const w = watch(dir, onChange)
        w.on('error', (e) => log(`Radar: watching ${dir}: ${e.message}`))
        return () => w.close()
      } catch (e) {
        // Without the watch the five-minute sweep still finds every change.
        log(`Radar: cannot watch ${dir}: ${e instanceof Error ? e.message : String(e)}`)
        return () => undefined
      }
    },
    launch,
    stop,
    provider,
    model: () => setting<string>(ctx.root, 'triageModel'),
    now: Date.now,
    swept: () => void radar?.sweep('chats'),
    async wentOn(links) {
      if (radar === null) return
      const closes = wentOnCloses(viewItems((await radar.payload()).view), links)
      if (closes.length > 0) await radar.overtaken(closes)
    },
    log,
  })

  const config = async () =>
    parseRadarConfig(await readFile(join(ctx.root, PROJECTS_FILE), 'utf8').catch(() => null))

  const curator = createCurator({
    store,
    async input() {
      const p = (await radar?.payload()) as RadarPayload
      const v = p.view
      return {
        items: viewItems(v),
        config: await config(),
        known: v.projects,
        cases: p.cases.map((c) => c.title),
      }
    },
    launch,
    stop,
    provider,
    model: () => setting<string>(ctx.root, 'curateModel'),
    now: Date.now,
    changed: () => radar?.changed(),
    overtaken: async (closes) => void (await radar?.overtaken(closes)),
    log,
  })

  const cases = caseFiles(ctx.root, log)
  const keeper = createKeeper({
    store,
    async input() {
      const p = (await radar?.payload()) as RadarPayload
      return { cases: p.cases, items: viewItems(p.view) }
    },
    write: (path, change) => cases.edit(path, change),
    launch,
    stop,
    provider,
    model: () => setting<string>(ctx.root, 'curateModel'),
    now: Date.now,
    changed: () => radar?.changed(),
    log,
  })

  const addTask = taskAdder({
    createTask: async (args) => (await ctx.call('tasks.create', args)) as { path: string },
    taskFolder: async () => (await setting<string>(ctx.root, 'taskFolder')).trim(),
    async annotate(path, fields) {
      const rel = vaultRelPath(path)
      const abs = await lockPath(ctx.root, rel)
      await withFileLock(abs, async () => {
        await writeAtomic(ctx.root, rel, withFrontmatter(await readFile(abs, 'utf8'), fields))
      })
    },
    place: (itemId, project) => radar!.place(itemId, project),
    sweep: () => void radar?.sweep('tasks'),
  })

  const writer = createTaskWriter({
    launch,
    stop,
    provider,
    model: () => setting<string>(ctx.root, 'curateModel'),
    async prompt(note, project) {
      const today = new Date().toISOString().slice(0, 10)
      if (project === undefined) return taskNotePrompt(note, null, today)
      const v = ((await radar?.payload()) as RadarPayload).view
      const items = viewItems(v).filter((i) => i.project === project)
      return taskNotePrompt(note, { name: project, config: await config(), items }, today)
    },
    create: addTask,
    now: Date.now,
    changed: () => radar?.changed(),
    log,
  })

  const dash = dashLauncher({
    run: runDashctl,
    git: (cwd, args) => runGit(cwd, args),
    reposOf: async (project) =>
      (await config()).projects.find((p) => p.name === project)?.repos ?? [],
  })
  const world = flowWorld({
    run: runDashctl,
    git: (cwd, args) => runGit(cwd, args),
    token: () => ctx.githubToken(),
    fetch: (url, init) => fetch(url, init),
  })
  const ports = portProbe()
  const flows = createFlows({
    store,
    world,
    ports,
    now: Date.now,
    dashProjects: (projects) => dash.mapped(projects),
    // Merged, and so (until deploys are watched) deployed: closed as
    // Radar's own close, its Dash task archived first, both undone by the
    // receipt it leaves.
    async finish(item, task, left) {
      if (radar === null) throw new Error('Radar is not running')
      await radar.finishFlow(item, task, (t) => dash.archive(t), left)
      if (task !== undefined) void radar.sweep('dash')
    },
    log,
  })

  radar = createRadar({
    store,
    flows,
    triage,
    curator,
    keeper,
    cases: () => cases.list(),
    writing: () => writer.pending(),
    now: Date.now,
    collectors: [
      githubCollector({
        token: () => ctx.githubToken(),
        fetch: (url, init) => fetch(url, init),
        viewer: (login) => {
          viewer = login
        },
      }),
      dashCollector(runDashctl, async (path) =>
        githubRepo(await runGit(path, ['remote', 'get-url', 'origin'])),
      ),
      sessionsCollector({
        projectsDir,
        git: (cwd, args) => runGit(cwd, args),
        exists,
      }),
      calendarCollector((name, params) => ctx.call(name, params)),
      mailCollector(
        (name, params) => ctx.call(name, params),
        () => setting<string>(ctx.root, 'mailQuery'),
      ),
      tasksCollector(vault),
      notesCollector(vault),
      meetingsCollector(vault),
      discord,
      mcp,
      conversations.collector,
    ],
    emit: (payload) => ctx.emit(ctx.remote, 'radar', payload),
    notify: (notice) => {
      // Holi's banners never cover Holi: in front, the window shows it.
      if (!ctx.notify({ ...notice, onClick: () => ctx.emit(ctx.remote, 'open', null) })) {
        ctx.emit(ctx.remote, 'notice', notice)
      }
    },
    morningHour: () => setting<number>(ctx.root, 'morningHour'),
    config,
    projectLimit: () => setting<number>(ctx.root, 'projectLimit'),
    projectItems: () => setting<number>(ctx.root, 'projectItems'),
    attention: attentionReader({ projectsDir, git: (cwd, args) => runGit(cwd, args) }),
    logDone: doneLogWriter(ctx.root, machineName(hostname())),
    done: async (id, reason) => {
      await ctx.call('radar.done', { id, reason })
    },
    log,
  })

  const unsnapshot = ctx.onSnapshot((s) => {
    const first = snapshot === null
    snapshot = s
    // The vault's own sources follow its scans, not a clock alone.
    if (!first) {
      void radar?.sweep('tasks')
      void radar?.sweep('notes')
    }
  })
  const unturns = ctx.hear('agent', 'turn-end', (p) => {
    const id = (p as { id?: unknown } | null)?.id
    if (typeof id !== 'string') return
    triage.turnEnded(id)
    curator.turnEnded(id)
    keeper.turnEnded(id)
    writer.turnEnded(id)
    mcp.turnEnded(id)
    conversations.turnEnded(id)
  })
  const unregister = ctx.register(
    RADAR_NAMESPACES,
    radarCapabilities({
      radar,
      triage,
      curator,
      cases,
      keeper,
      mcp,
      conversations,
      hook: heard,
      dash,
      flows: world,
      ports,
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      now: Date.now,
      addTask,
      writer,
      details: detailsReader({
        readVault: async (path) =>
          readFile(await lockPath(ctx.root, vaultRelPath(path)), 'utf8').catch(() => null),
        call: (name, params) => ctx.call(name, params),
        githubBody: (id) =>
          githubBody(
            { token: () => ctx.githubToken(), fetch: (url, init) => fetch(url, init) },
            id,
          ),
        async reading(session) {
          const progress = (await store.read()).progress[session]
          return progress === undefined ? null : { progress, turns: await lastTurns(progress.file) }
        },
      }),
      contact: contactFinder((name, params) => ctx.call(name, params)),
      async conversationTask(session) {
        const state = await store.read()
        const progress = state.progress[session]
        return progress === undefined ? null : dashTaskOf(progress, state.signals.dash ?? [])
      },
      async openLink(url) {
        const { shell } = await import('electron')
        await shell.openExternal(url)
      },
      messageIds: async (thread) =>
        (await ctx.call('google.messageIds', { id: thread })) as string[],
      createTask: async (args) => (await ctx.call('tasks.create', args)) as { path: string },
      completeTask: async (path) => {
        const was =
          (snapshot === null
            ? undefined
            : snapshotTasks(snapshot).items.find((t) => t.path === path)
          )?.status ?? 'todo'
        const { done } = completionStatuses(await readVaultStatuses(ctx.root))
        await ctx.call('tasks.update', { path, patch: { status: done } })
        return { was, set: done }
      },
      setTaskStatus: async (path, status) => {
        await ctx.call('tasks.update', { path, patch: { status } })
      },
      deleteTask: async (path) => {
        await ctx.call('tasks.delete', { path })
      },
      taskFolder: async () => (await setting<string>(ctx.root, 'taskFolder')).trim(),
      discord: {
        hasToken: async () => (await discordToken.read()) !== null,
        setToken: (token) => discordToken.write(token),
      },
    }),
  )
  radar.start()
  const unwatchMail = watchMail({
    cursor: async () =>
      ((await ctx.call('google.mailCursor', {})) as { historyId: string | null }).historyId,
    moved: () => void radar?.sweep('mail'),
    log,
  })

  return () => {
    unwatchMail()
    if (heardTimer !== null) clearTimeout(heardTimer)
    unsnapshot()
    unturns()
    unregister()
    discord.stop()
    curator.dispose()
    keeper.dispose()
    writer.dispose()
    conversations.dispose()
    radar?.dispose()
  }
}

export const radarMain: MainPlugin = {
  info: RADAR_INFO,
  seed: radarSeed,
  activate,
}
