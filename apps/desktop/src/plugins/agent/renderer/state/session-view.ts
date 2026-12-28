import { atom } from 'jotai'
import { fileKind, type AgentProviderId } from '@holi/shared'
import {
  activeRemoteAtom,
  appModeAtom,
  openNextBeside,
  type ConversationContext,
  type ConversationStart,
  toast,
} from '@/plugin-api'
import { agentCap } from '../agent-cap'
import { agentsViewAtom, viewTerminalsAtom } from './agents-view'
import { pickedProviderAtom, providerLabel, providersAtom } from './providers'
import { agentGeometryAtom, agentHistoryAtom } from './sessions'
import { respawnSessionAtom, type AgentResult } from './send'

/** @public */
export function contextLine(item: ConversationContext): string {
  if (item.kind === 'files') return filesContext(item.files)
  if (item.kind === 'passage') {
    return [
      `This is about a passage I selected in ${item.path}. It is context for our conversation, not a request to change the document:`,
      '',
      '<passage>',
      item.text,
      '</passage>',
    ].join('\n')
  }
  return `This is about the vault app "${item.name}", the folder ${item.path} (its page is index.html, its manifest app.yaml).`
}

type ContextFile = Extract<ConversationContext, { kind: 'files' }>['files'][number]

function isBinary(path: string): boolean {
  const kind = fileKind(path)
  return kind === 'pdf' || kind === 'image' || kind === 'doc'
}

function filesContext(files: readonly ContextFile[]): string {
  const named = (file: ContextFile) =>
    file.folder ? `${file.path}/ (a folder: look inside)` : file.path
  const binary = files
    .filter((file) => !file.folder && isBinary(file.path))
    .map((file) => file.path)
  const one = files.length === 1 ? files[0] : undefined
  const these = one === undefined ? 'these files' : one.folder ? 'this folder' : 'this file'
  return [
    one === undefined
      ? [`${files.length} files in the vault:`, ...files.map((file) => `- ${named(file)}`)].join(
          '\n',
        )
      : `${one.folder ? 'A folder' : 'A file'} in the vault: ${named(one)}`,
    ...(binary.length === 0
      ? []
      : [
          `Binary, so extract ${binary.length === 1 ? 'it' : 'them'} with your own tools (read a PDF directly): ${binary.join(', ')}`,
        ]),
    `[the user started this session with ${these} as context. Ask what to do with it, the user will instruct. Briefly list 1-2 ideas]`,
  ].join('\n\n')
}

/** @public */
export function withContext(
  text: string,
  context: readonly ConversationContext[] | undefined,
): string {
  if (context === undefined || context.length === 0) return text
  const lines = context.map(contextLine).join('\n')
  return text.trim() === '' ? lines : `${lines}\n\n${text}`
}

export type StartedResult = { ok: true; sessionId: string } | { ok: false; message: string }

export const startViewSessionAtom = atom(
  null,
  async (
    get,
    set,
    args: {
      provider?: AgentProviderId
      prompt?: string
      resume?: string
      beside?: boolean
      silent?: boolean
    } = {},
  ): Promise<StartedResult> => {
    const remote = get(activeRemoteAtom)
    if (remote === null) return { ok: false, message: 'No vault is open.' }
    const named = args.provider ?? get(pickedProviderAtom)
    const prompt = args.prompt?.trim()
    const res = await agentCap.start(remote, {
      ...(named === null ? {} : { provider: named }),
      ...(prompt ? { prompt, name: prompt } : {}),
      ...(args.resume === undefined ? {} : { resume: args.resume }),
      ...get(agentGeometryAtom),
    })
    if (!res.ok) {
      const what = named === null ? 'the session' : providerLabel(get(providersAtom), named)
      if (!args.silent) toast.error(`Couldn't start ${what}. ${res.message}`)
      return res
    }
    set(viewTerminalsAtom, (t) => ({ ...t, [res.sessionId]: res.terminalId }))
    if (args.beside) openNextBeside()
    set(appModeAtom, 'agents')
    set(agentsViewAtom, { kind: 'session', id: res.sessionId })
    return { ok: true, sessionId: res.sessionId }
  },
)

export const startConversationViewAtom = atom(
  null,
  async (get, set, start: ConversationStart): Promise<AgentResult> => {
    const beside = start.beside ? { beside: true } : {}
    const asks = start.context?.some((item) => item.kind === 'files') ?? false
    if (asks || start.text.trim() !== '') {
      const res = await set(startViewSessionAtom, {
        prompt: withContext(start.text, start.context),
        silent: true,
        ...beside,
      })
      return res.ok ? { ok: true } : res
    }
    const res = await set(startViewSessionAtom, { ...beside, silent: true })
    if (!res.ok) return res
    const context = withContext('', start.context)
    const remote = get(activeRemoteAtom)
    if (context === '' || remote === null) return { ok: true }
    const sent = await agentCap.send(remote, { text: `${context}\n\n`, target: res.sessionId })
    return sent.ok ? { ok: true } : sent
  },
)

export const showSessionAtom = atom(
  null,
  async (get, set, args: { session: string; live: boolean }): Promise<AgentResult> => {
    const ownPast = get(agentHistoryAtom).some(
      (row) => row.id === args.session && /^p[0-9a-f]{12}$/.test(row.id),
    )
    if (!args.live && !ownPast) {
      const res = await set(respawnSessionAtom, args.session)
      if (!res.ok) return res
    }
    set(appModeAtom, 'agents')
    set(agentsViewAtom, { kind: 'session', id: args.session })
    return { ok: true }
  },
)
