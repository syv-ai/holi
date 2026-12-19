import { randomUUID } from 'node:crypto'
import { stripVTControlCharacters, TextDecoder } from 'node:util'
import { createRequire } from 'node:module'
import { setTimeout as delay } from 'node:timers/promises'

const startOwnedPty = (options: Record<string, unknown>) =>
  (
    createRequire(import.meta.url)('../../../../../../../scripts/pi-native-tui-process.mjs') as {
      startOwnedPty(options: Record<string, unknown>): Promise<Handle>
    }
  ).startOwnedPty(options)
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
  waitForNativePid?(readinessTimeoutMs?: number): Promise<number>
  resize(
    columns: number,
    rows: number,
    canResize?: () => boolean,
  ): Promise<{ columns: number; rows: number } | null>
  waitForExit(): Promise<unknown>
  close(): Promise<Receipt>
}
type Launch = (args: OpenArgs) => Promise<Handle>
export const FOLDER_TRUST_PROMPT = 'Trust this folder? 1. Trust and continue 2. Quit'
export const HOOKS_REVIEW_PROMPT =
  "Hooks need review <count> hooks are new or changed. Hooks can run outside the sandbox after you trust them. 1. Review hooks 2. Trust all and continue 3. Continue without trusting (hooks won't run) enter confirm esc skip"
type FixturePrompt = typeof FOLDER_TRUST_PROMPT | typeof HOOKS_REVIEW_PROMPT
type FixtureConsent = (
  args: OpenArgs,
  prompt: FixturePrompt,
  outputOffset: number,
) => Promise<{ root: string; input: string } | null>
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
  fixtureConsents: Array<{
    prompt: FixturePrompt
    root: string
    input: string
    outputOffset: number
  }>
  fixturePromptsHandled: Set<FixturePrompt>
  replyTail: Promise<void>
  dispatchTail: Promise<unknown>
  receipt?: Receipt
  timer?: ReturnType<typeof setInterval>
  retired?: boolean
  draining?: boolean
  presentation?: { lease: PresentationLease; onData: (data: string) => void; onExit?: () => void }
  failure?: Error
}
export interface CodexTuiTerminals {
  open(args: OpenArgs): { ok: true; id: string } | { ok: false; message: string }
  close(id: string): Promise<void>
  claim(id: string, lease: PresentationLease): boolean
  attach(
    id: string,
    lease: PresentationLease,
    onData: (data: string) => void,
    onExit?: () => void,
  ): Promise<{ output: string; detach(): void } | null>
  discard(id: string, lease: PresentationLease): Promise<boolean>
  paste(id: string, text: string, lease: PresentationLease): boolean
  list(): Array<{ id: string; launchedFor: string | null; title: string }>
  write(id: string, bytes: string, lease?: PresentationLease): Promise<void>
  resize(
    id: string,
    columns: number,
    rows: number,
    lease: PresentationLease,
  ): Promise<{ columns: number; rows: number } | null>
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
  const deliver = (s: Session, text: string, present = true) => {
    s.output = (s.output + text).slice(-MAX_CAPTURE)
    s.args.onOutput?.(text)
    if (present && s.presentation && s.presentation.lease() && !s.draining && !s.retired)
      s.presentation.onData(text)
    if (s.draining) return
    s.query += text
    s.consentQuery = stripVTControlCharacters(s.consentQuery + text).slice(-4096)
    const consentText = s.consentQuery.replace(/\s+/g, '').toLowerCase()
    const prompt =
      consentText.includes('trustthisfolder?') &&
      consentText.includes('1.trustandcontinue') &&
      consentText.includes('2.quit')
        ? FOLDER_TRUST_PROMPT
        : (consentText.includes('hooksneedreview') ||
              (consentText.includes('hooks') && consentText.includes('eedreview'))) &&
            /\d+hooksareneworchanged/.test(consentText) &&
            consentText.includes('1.reviewhooks') &&
            consentText.includes('2.trustallandcontinue') &&
            consentText.includes("3.continuewithouttrusting(hookswon'trun)") &&
            consentText.includes('enterconfirm') &&
            consentText.includes('escskip')
          ? HOOKS_REVIEW_PROMPT
          : undefined
    if (fixtureConsent && prompt && !s.fixturePromptsHandled.has(prompt)) {
      s.fixturePromptsHandled.add(prompt)
      const outputOffset = s.handle?.output.length ?? Buffer.byteLength(s.output)
      s.consentQuery = ''
      void fixtureConsent(s.args, prompt, outputOffset)
        .then(async (consent) => {
          if (!consent || s.draining || s.retired) return
          await delay(250)
          if (s.draining || s.retired) return
          s.fixtureConsents.push({ prompt, ...consent, outputOffset })
          for (const input of prompt === HOOKS_REVIEW_PROMPT ? ['\x1b[B', '\r'] : ['\r']) {
            s.inputs.push(input)
            s.args.onInput?.(input)
            await s.handle?.write(input)
          }
        })
        .catch((error: unknown) => {
          s.failure = error instanceof Error ? error : new Error(String(error))
        })
    }
    for (;;) {
      if (s.presentation && s.presentation.lease() && !s.draining && !s.retired) break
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
        await s.dispatchTail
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
        s.presentation?.onExit?.()
        s.presentation = undefined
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
      const id = `codex-${randomUUID()}`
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
        fixturePromptsHandled: new Set(),
        replyTail: Promise.resolve(),
        dispatchTail: Promise.resolve(),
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
    async attach(id, lease, onData, onExit) {
      const s = sessions.get(id)
      if (!lease() || !s || s.draining || s.retired) return null
      await s.start
      if (!lease() || s.draining || s.retired || !s.handle) return null
      const fresh = s.handle.output.subarray(s.offset)
      s.offset = s.handle.output.length
      const presentation = { lease, onData, onExit }
      s.query = ''
      s.presentation = presentation
      if (fresh.length) {
        deliver(s, s.decoder.decode(fresh, { stream: true }), false)
      }
      return {
        output: s.output,
        detach() {
          if (s.presentation === presentation) s.presentation = undefined
        },
      }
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
    async resize(id, columns, rows, lease) {
      const s = sessions.get(id)
      if (!s || !lease() || s.retired || s.draining || s.claimant !== lease) return null
      const work = s.dispatchTail.then(async () => {
        if (!lease() || s.retired || s.draining || s.claimant !== lease) return null
        await s.start
        if (!lease() || s.retired || s.draining || s.claimant !== lease || !s.handle) return null
        const applied = await s.handle.resize(
          columns,
          rows,
          () => lease() && !s.retired && !s.draining && s.claimant === lease,
        )
        if (!lease() || s.retired || s.draining || s.claimant !== lease) return null
        return applied
      })
      s.dispatchTail = work.then(
        () => undefined,
        () => undefined,
      )
      return work
    },
    async write(id, bytes, presenting) {
      const s = sessions.get(id)
      const lease = presenting ?? s?.claimant
      if (!s || !lease?.() || s.retired || s.draining) return
      const work = s.dispatchTail.then(async () => {
        await s.start
        if (!lease() || !s.handle || s.draining || s.retired) return
        s.inputs.push(bytes)
        s.args.onInput?.(bytes)
        await s.handle.write(bytes)
      })
      s.dispatchTail = work.then(
        () => undefined,
        () => undefined,
      )
      await work
    },
    snapshot(id) {
      const s = sessions.get(id)
      if (s?.handle) {
        const fresh = s.handle.output.subarray(s.offset)
        s.offset = s.handle.output.length
        if (fresh.length) deliver(s, s.decoder.decode(fresh, { stream: true }))
      }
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
