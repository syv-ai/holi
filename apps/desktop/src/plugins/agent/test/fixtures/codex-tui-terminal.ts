import { stripVTControlCharacters, TextDecoder } from 'node:util'
import { createRequire } from 'node:module'
import { setTimeout as delay } from 'node:timers/promises'

const { startOwnedPty } = createRequire(import.meta.url)(
  '../../../../../../../scripts/pi-native-tui-process.mjs',
) as { startOwnedPty(options: Record<string, unknown>): Promise<Handle> }
import type { OpenArgs, PresentationLease } from '../../main/host/terminals'

const MAX_CAPTURE = 262_144
const REPLIES: ReadonlyArray<[string, string]> = [
  ['\x1b[6n', '\x1b[1;1R'],
  ['\x1b[?u', '\x1b[?0u'],
  ['\x1b[c', '\x1b[?1;2c'],
]
type Receipt = { drained: boolean }
type Handle = {
  output: Buffer
  failure?: Error
  nativeExit?: { code: number; signal: string | null }
  write(bytes: string): Promise<void>
  waitForExit(): Promise<unknown>
  close(): Promise<Receipt>
}
type Launch = (args: OpenArgs) => Promise<Handle>
const FOLDER_TRUST_PROMPT = 'Trust this folder? 1. Trust and continue 2. Quit'
type FixtureConsent = (args: OpenArgs, prompt: typeof FOLDER_TRUST_PROMPT) => Promise<string | null>
type Session = {
  args: OpenArgs
  claimant: PresentationLease
  start: Promise<void>
  handle?: Handle
  closeWork?: Promise<void>
  offset: number
  output: string
  inputs: string[]
  decoder: TextDecoder
  query: string
  consentQuery: string
  fixtureConsents: Array<{ prompt: typeof FOLDER_TRUST_PROMPT; root: string; input: string }>
  fixtureConsentHandled?: boolean
  replyTail: Promise<void>
  receipt?: Receipt
  timer?: ReturnType<typeof setInterval>
  retired?: boolean
  draining?: boolean
  failure?: Error
}
export interface CodexTuiTerminals {
  open(args: OpenArgs): { ok: true; id: string } | { ok: false; message: string }
  close(id: string): Promise<void>
  claim(id: string, lease: PresentationLease): boolean
  discard(id: string, lease: PresentationLease): Promise<boolean>
  paste(id: string, text: string, lease: PresentationLease): boolean
  list(): Array<{ id: string; launchedFor: string | null; title: string }>
  write(id: string, bytes: string, lease?: PresentationLease): Promise<void>
  snapshot(id: string): {
    output: string
    inputs: string[]
    fixtureConsents: Array<{ prompt: string; root: string; input: string }>
    receipt?: Receipt
  }
}

export function createCodexTuiTerminals({
  launch,
  fixtureConsent,
}: {
  launch?: Launch
  fixtureConsent?: FixtureConsent
} = {}): CodexTuiTerminals {
  const sessions = new Map<string, Session>()
  let serial = 0
  const deliver = (s: Session, text: string) => {
    s.output = (s.output + text).slice(-MAX_CAPTURE)
    s.args.onOutput?.(text)
    if (s.draining) return
    s.query += text
    s.consentQuery = stripVTControlCharacters(s.consentQuery + text).slice(-4096)
    const consentText = s.consentQuery.replace(/\s+/g, '').toLowerCase()
    if (
      fixtureConsent &&
      !s.fixtureConsentHandled &&
      consentText.includes('trustthisfolder?') &&
      consentText.includes('1.trustandcontinue') &&
      consentText.includes('2.quit')
    ) {
      s.fixtureConsentHandled = true
      s.consentQuery = ''
      void fixtureConsent(s.args, FOLDER_TRUST_PROMPT)
        .then(async (root) => {
          if (!root || s.draining || s.retired) return
          await delay(250)
          if (s.draining || s.retired) return
          const input = '\r'
          s.fixtureConsents.push({ prompt: FOLDER_TRUST_PROMPT, root, input })
          s.inputs.push(input)
          s.args.onInput?.(input)
          await s.handle?.write(input)
        })
        .catch((error: unknown) => {
          s.failure = error instanceof Error ? error : new Error(String(error))
        })
    }
    for (;;) {
      const found = REPLIES.map(([query, reply]) => ({
        query,
        reply,
        index: s.query.indexOf(query),
      }))
        .filter(({ index }) => index >= 0)
        .sort((a, b) => a.index - b.index)[0]
      if (!found) break
      s.query = s.query.slice(found.index + found.query.length)
      s.replyTail = s.replyTail
        .then(() => (s.draining ? undefined : s.handle?.write(found.reply)))
        .catch((error: unknown) => {
          if (!s.draining) s.failure = error instanceof Error ? error : new Error(String(error))
        })
    }
    s.query = s.query.slice(-16)
  }
  const stop = (_id: string, s: Session): Promise<void> => {
    s.draining = true
    s.closeWork ??= (async () => {
      try {
        await s.start
        if (!s.handle) return
        s.draining = true
        const physical = Promise.resolve().then(() => s.handle!.close())
        s.args.onDraining?.(physical.then(() => {}))
        const receipt = await physical
        if (!receipt.drained) throw new Error('PTY drainage is unconfirmed')
        s.receipt = receipt
        if (s.timer) clearInterval(s.timer)
        s.timer = undefined
        const trailing = s.handle.output.subarray(s.offset)
        s.offset += trailing.length
        const final = s.decoder.decode(trailing, { stream: true }) + s.decoder.decode()
        if (final) deliver(s, final)
        await s.args.onExit?.()
        s.args.onRetired?.()
        s.retired = true
      } catch (error) {
        if (s.timer) clearInterval(s.timer)
        s.timer = undefined
        s.failure = error instanceof Error ? error : new Error(String(error))
        s.closeWork = undefined
        throw error
      }
    })()
    return s.closeWork
  }
  return {
    open(args) {
      if (!args.lease()) return { ok: false, message: 'The presentation is no longer active.' }
      const id = `codex-${++serial}`
      const s: Session = {
        args,
        claimant: args.lease,
        start: Promise.resolve(),
        offset: 0,
        output: '',
        inputs: [],
        decoder: new TextDecoder(),
        query: '',
        consentQuery: '',
        fixtureConsents: [],
        replyTail: Promise.resolve(),
      }
      sessions.set(id, s)
      const make =
        launch ??
        (async (openArgs: OpenArgs) => {
          const command = openArgs.command
          if (!command) throw new Error(openArgs.notInstalled)
          return startOwnedPty({
            command: command.bin,
            args: command.args,
            cwd: openArgs.cwd,
            env: command.env,
            stateDirectory: `${openArgs.cwd}/.holi-codex-tui-${id}`,
            timeoutMs: 45_000,
          })
        })
      s.start = make(args)
        .then((handle) => {
          s.handle = handle
          s.timer = setInterval(() => {
            const fresh = handle.output.subarray(s.offset)
            s.offset = handle.output.length
            if (fresh.length) deliver(s, s.decoder.decode(fresh, { stream: true }))
          }, 10)
          void handle
            .waitForExit()
            .then(
              () => stop(id, s),
              () => stop(id, s),
            )
            .catch(() => {})
        })
        .catch((error: unknown) => {
          if (s.timer) clearInterval(s.timer)
          s.failure = error instanceof Error ? error : new Error(String(error))
          const cleanup = stop(id, s)
          void cleanup.catch(() => {})
          args.onStartupCleanup?.(cleanup)
          throw error
        })
      void s.start.catch(() => {})
      return { ok: true, id }
    },
    close(id) {
      const s = sessions.get(id)
      return s ? stop(id, s) : Promise.resolve()
    },
    claim(id, lease) {
      const s = sessions.get(id)
      if (!lease() || !s || s.draining || s.retired) return false
      s.claimant = lease
      return true
    },
    async discard(id, lease) {
      const s = sessions.get(id)
      if (!s || s.claimant !== lease) return false
      await this.close(id)
      return true
    },
    paste(id, text, lease) {
      const s = sessions.get(id)
      if (!lease() || !s || s.draining || s.retired) return false
      void this.write(id, `\x1b[200~${text}\x1b[201~`, lease)
      return sessions.has(id)
    },
    list: () =>
      [...sessions]
        .filter(([, s]) => !s.retired)
        .map(([id, s]) => ({ id, launchedFor: s.args.attach ?? null, title: '' })),
    async write(id, bytes, presenting) {
      const s = sessions.get(id)
      const lease = presenting ?? s?.claimant
      if (!s || !lease?.() || s.retired || s.draining) return
      await s.start
      if (!lease() || !s.handle || s.draining || s.retired) return
      s.inputs.push(bytes)
      s.args.onInput?.(bytes)
      await s.handle.write(bytes)
    },
    snapshot(id) {
      const s = sessions.get(id)
      return s
        ? {
            output: s.output,
            inputs: [...s.inputs],
            fixtureConsents: [...s.fixtureConsents],
            ...(s.receipt ? { receipt: s.receipt } : {}),
          }
        : { output: '', inputs: [], fixtureConsents: [] }
    },
  }
}
