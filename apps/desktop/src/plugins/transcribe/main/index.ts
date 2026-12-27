import { join } from 'node:path'
import {
  jsonFileStore,
  readVaultEnv,
  readDefaultAgent,
  type AgentRunStatus,
  type MainPlugin,
} from '../../../main/plugin-api'
import { TRANSCRIBE_INFO } from '../info'
import { meetingCapabilities, MEETING_NAMESPACES } from './capabilities'
import { createMeetings } from './engine'
import { createProfiles, parseProfilesFile } from './profiles'
import type { Launched } from './scribe'
import { createSpeechKey } from './speech-key'
import { createSpeechServices } from './speech-service'
import { createSileroVad, dataUrlBytes } from './silero'
import SILERO_VAD from './assets/silero-vad.onnx?url&inline'
import { readVaultHead, removeVaultFiles, vaultFolderExists, writeVaultText } from './vault-write'

const DRAIN_MS = 15_000

const wakers = new Set<() => void>()

export const transcribeMain: MainPlugin = {
  info: TRANSCRIBE_INFO,
  async activate(ctx) {
    const profiles = createProfiles(
      jsonFileStore(join(ctx.userData, 'meeting-profiles.json'), parseProfilesFile),
    )
    const { speechKeyStore } = await import('./electron')
    const fetchImpl = (url: string, init: RequestInit) => fetch(url, init)
    const services = createSpeechServices(join(ctx.userData, 'speech-service.json'))
    const speechKey = createSpeechKey({
      store: speechKeyStore(ctx.userData, ctx.credentials),
      vaultEnv: () => readVaultEnv(ctx.root),
      service: () => services.read(),
      fetch: fetchImpl,
      changed: () => {
        for (const wake of wakers) wake()
      },
    })
    let folders: readonly string[] = []
    const meetings = createMeetings({
      dir: join(ctx.userData, 'meetings'),
      remote: ctx.remote,
      root: ctx.root,
      profiles,
      fetch: fetchImpl,
      apiKey: (service) => speechKey.resolve(service),
      service: () => services.read(),
      writeFile: (rel, text, guard) => writeVaultText(ctx.root, rel, text, guard),
      folderExists: (rel) => vaultFolderExists(ctx.root, rel),
      removeFiles: (rels, folder, guard) => removeVaultFiles(ctx.root, rels, folder, guard),
      readHead: (rel) => readVaultHead(ctx.root, rel),
      folders: () => folders,
      emit: (name, payload) => ctx.emit(ctx.remote, name, payload),
      agent: {
        launch: async (args) => (await ctx.call('agent.launch', args)) as Launched,
        start: async (args) => (await ctx.call('agent.start', args)) as Launched,
        runStatus: async (session) =>
          (await ctx.call('agent.runStatus', { id: session })) as AgentRunStatus,
        message: (session, text) => ctx.call('agent.message', { session, text }),
        reply: async (session) =>
          ((await ctx.call('agent.reply', { session })) as { output: string | null }).output,
        stop: (session) => ctx.call('agent.stop', { id: session }),
        createTask: async (args) => (await ctx.call('tasks.create', args)) as { path: string },
        updateTask: async ({ path, description }) => {
          await ctx.call('tasks.update', { path, patch: { description } })
        },
        sendToHoli: async (args) => (await ctx.call('holis.send', args)) as { sessionId: string },
      },
      provider: () => readDefaultAgent(ctx.root),
      log: (level, message) =>
        level === 'debug' ? console.debug(`[transcribe] ${message}`) : ctx.log(level, message),
      vad: createSileroVad({
        model: () => dataUrlBytes(SILERO_VAD),
        log: (level, message) => ctx.log(level, message),
      }),
    })
    const unscanned = ctx.onSnapshot((snapshot) => {
      folders = snapshot.dirs
      void meetings.follow()
    })
    const wake = () => meetings.wake()
    wakers.add(wake)
    const unsessions = ctx.hear('agent', 'sessions', (list) => meetings.scribe.hearSessions(list))
    const unturns = ctx.hear('agent', 'turn-end', (p) => {
      const id = (p as { id?: unknown } | null)?.id
      if (typeof id === 'string') meetings.scribe.hearTurnEnd(id)
    })
    const unregister = ctx.register(
      MEETING_NAMESPACES,
      meetingCapabilities({
        meetings,
        profiles,
        speechKey,
        services,
        remote: ctx.remote,
        serviceChanged: () => {
          for (const w of wakers) w()
        },
      }),
    )
    await meetings.load()
    void ctx
      .call('agent.sessions', {})
      .then((list) => meetings.scribe.hearSessions(list))
      .catch(() => {})
    return async () => {
      ctx.emit(ctx.remote, 'stop-recording', null)
      await meetings.drain(DRAIN_MS)
      wakers.delete(wake)
      unscanned()
      unsessions()
      unturns()
      unregister()
      await meetings.dispose()
    }
  },
}
