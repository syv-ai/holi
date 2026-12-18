import { SiGithub } from '@icons-pack/react-simple-icons'
import { useSetAtom } from 'jotai'
import { Check, Copy } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import { BrandMark } from '@/composites/brand-mark'
import { ScreenArcade } from '@/composites/arcade/screen-arcade'
import { Button } from '@/components/ui/button'
import { InputOTP, InputOTPGroup, InputOTPSeparator, InputOTPSlot } from '@/components/ui/input-otp'
import { IconButton } from '@/composites/icon-button'
import { RevealButton } from './reveal-button'
import { cn } from '@/lib/cn'
import { trpc } from '@/lib/trpc'
import { sessionAtom } from '@/state/session'
import { openExternal } from '@/lib/open-external'

const settle = { type: 'spring', duration: 0.4, bounce: 0.15 } as const
const instant = { duration: 0 } as const

const SIGN_IN_COLUMNS = {
  '--sign-in-columns': 'minmax(0,1fr) minmax(0,420px)',
} as React.CSSProperties

type Phase =
  | { kind: 'idle' }
  | { kind: 'starting' }
  | { kind: 'waiting'; userCode: string; verificationUri: string }
  | { kind: 'denied' }
  | { kind: 'expired' }
  | { kind: 'failed'; message: string }

const FINE_GRAINED_TOKEN_DOCS =
  'https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens#creating-a-fine-grained-personal-access-token'

export function SignIn() {
  const setSession = useSetAtom(sessionAtom)
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' })
  const [copied, setCopied] = useState(false)
  const running = useRef(false)
  const attempt = useRef(0)
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(
    () => () => {
      if (running.current) void trpc.auth.cancelSignIn.mutate()
      if (copiedTimer.current) clearTimeout(copiedTimer.current)
    },
    [],
  )

  async function copyCode(code: string) {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      if (copiedTimer.current) clearTimeout(copiedTimer.current)
      copiedTimer.current = setTimeout(() => setCopied(false), 1500)
    } catch {}
  }

  async function start() {
    const mine = ++attempt.current
    setPhase({ kind: 'starting' })
    running.current = true
    try {
      const code = await trpc.auth.signIn.mutate()
      if (mine !== attempt.current) return
      setPhase({ kind: 'waiting', userCode: code.userCode, verificationUri: code.verificationUri })
      const result = await trpc.auth.awaitSignIn.mutate()
      if (mine !== attempt.current) return
      running.current = false
      if (result.kind === 'granted') setSession(result.viewer)
      else if (result.kind === 'cancelled') setPhase({ kind: 'idle' })
      else setPhase({ kind: result.kind })
    } catch (err) {
      if (mine !== attempt.current) return
      running.current = false
      setPhase({ kind: 'failed', message: err instanceof Error ? err.message : String(err) })
    }
  }

  function cancel() {
    attempt.current++
    running.current = false
    setPhase({ kind: 'idle' })
    void trpc.auth.cancelSignIn.mutate()
  }

  const reduced = useReducedMotion() ?? false
  const focused = phase.kind === 'starting' || phase.kind === 'waiting'

  return (
    <div
      data-glass-ground=""
      className="relative isolate h-screen w-full overflow-hidden bg-background text-foreground"
    >
      <ScreenArcade />

      {}
      <div className="relative h-full overflow-y-auto">
        <div className="flex min-h-full flex-col px-6 py-7 sm:px-12 sm:py-10 lg:px-14 lg:py-12">
          <header className="flex items-center justify-between">
            <BrandMark />
          </header>

          <main
            data-arcade-keepout=""
            className="mx-auto flex w-full max-w-6xl flex-1 items-center py-16 sm:py-20 lg:py-24"
          >
            <div
              className={cn(
                'relative grid w-full grid-cols-1 items-center justify-items-center gap-14 sm:gap-16 lg:gap-24',
                !focused && 'lg:grid-cols-(--sign-in-columns) lg:justify-items-stretch',
              )}
              style={SIGN_IN_COLUMNS}
            >
              {}
              <AnimatePresence mode="popLayout" initial={false}>
                {!focused && (
                  <motion.div
                    key="pitch"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    transition={reduced ? instant : settle}
                  >
                    <Pitch />
                  </motion.div>
                )}
              </AnimatePresence>
              <motion.div
                layout="position"
                transition={reduced ? instant : settle}
                className="w-full max-w-105"
              >
                <div className="flex w-full flex-col items-center gap-7 text-center sm:gap-8">
                  <div className="flex flex-col gap-2">
                    <h2 className="text-xl font-semibold tracking-tight">Sign in to Holi</h2>
                    <p className="type-label text-balance">
                      {phase.kind === 'waiting'
                        ? 'Enter this code on GitHub to finish signing in.'
                        : 'Use your GitHub account. Holi opens GitHub in your browser to confirm.'}
                    </p>
                  </div>

                  {phase.kind === 'waiting' ? (
                    <Waiting
                      userCode={phase.userCode}
                      verificationUri={phase.verificationUri}
                      copied={copied}
                      onCopy={() => void copyCode(phase.userCode)}
                      onCancel={cancel}
                    />
                  ) : (
                    <div className="flex flex-col items-center gap-3">
                      {}
                      <RevealButton
                        icon={SiGithub}
                        open={phase.kind !== 'idle'}
                        disabled={phase.kind === 'starting'}
                        onClick={() => void start()}
                        label={
                          phase.kind === 'starting'
                            ? 'Opening GitHub…'
                            : phase.kind === 'idle'
                              ? 'Continue with GitHub'
                              : 'Try again'
                        }
                      />
                      <Outcome phase={phase} />
                    </div>
                  )}

                  {}
                  <p className="text-center type-caption text-pretty">
                    Holi requests broad repo access.{' '}
                    <Button
                      variant="link"
                      size="inline"
                      onClick={() => openExternal(FINE_GRAINED_TOKEN_DOCS)}
                    >
                      Prefer a fine-grained token?
                    </Button>
                  </p>
                </div>
              </motion.div>
            </div>
          </main>

          <footer className="mx-auto w-full max-w-6xl pt-10 pb-6 sm:pt-14">
            <p className="text-center type-caption">
              Holi has no server. Your GitHub token is encrypted on this computer and used only to
              talk to GitHub.
            </p>
          </footer>
        </div>
      </div>
    </div>
  )
}

function Pitch() {
  return (
    <div className="flex max-w-xl flex-col gap-7 sm:gap-8">
      <div className="inline-flex w-fit items-center gap-2 rounded-full border border-border/60 bg-background/80 px-3 py-1 type-label font-medium tracking-tight backdrop-blur-sm">
        <span className="size-1.5 rounded-full bg-primary" aria-hidden="true" />
        <span>Local-first notes on GitHub</span>
      </div>
      <h1 className="text-4xl leading-none font-semibold tracking-tight text-balance sm:text-5xl lg:text-6xl">
        Your notes, in a repo you{' '}
        <span className="bg-linear-to-r from-orange-500 via-pink-500 to-violet-500 bg-clip-text text-transparent">
          own
        </span>
        .
      </h1>
      <p className="max-w-xl text-base leading-relaxed text-pretty text-muted-foreground sm:text-lg">
        Holi keeps your notes, tasks and agent in a markdown vault: a GitHub repository cloned to
        this computer. It works offline and syncs when you are back.
      </p>
    </div>
  )
}

function Waiting({
  userCode,
  verificationUri,
  copied,
  onCopy,
  onCancel,
}: {
  userCode: string
  verificationUri: string
  copied: boolean
  onCopy: () => void
  onCancel: () => void
}) {
  const parts = userCode.split('-')
  const chars = parts.join('')
  const groups = parts.map((text, i) => ({ text, start: parts.slice(0, i).join('').length }))

  return (
    <div className="flex flex-col items-center gap-4 motion-in-fade">
      <div className="flex items-center gap-2">
        <InputOTP
          aria-label="GitHub device code"
          value={chars}
          maxLength={chars.length}
          readOnly
          containerClassName="font-mono"
        >
          {groups.map(({ text, start }, g) => (
            <div key={g} className="contents">
              {g > 0 && <InputOTPSeparator />}
              <InputOTPGroup>
                {[...text].map((_, i) => (
                  <InputOTPSlot key={i} index={start + i} />
                ))}
              </InputOTPGroup>
            </div>
          ))}
        </InputOTP>
        <IconButton label="Copy code" tooltip={copied ? 'Copied' : 'Copy code'} onClick={onCopy}>
          {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
        </IconButton>
      </div>
      <Button variant="link" size="inline" onClick={() => openExternal(verificationUri)}>
        Open {verificationUri.replace(/^https?:\/\//, '')}
      </Button>
      <div className="flex w-full items-center justify-between gap-2">
        <p className="flex items-center gap-2 type-caption">
          <span className="size-1.5 rounded-full bg-primary motion-pulse" aria-hidden="true" />
          Waiting for you to approve…
        </p>
        <Button variant="ghost" size="sm" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  )
}

function Outcome({ phase }: { phase: Phase }) {
  if (phase.kind === 'denied')
    return <p className="text-center type-caption">Sign-in was cancelled on GitHub.</p>
  if (phase.kind === 'expired')
    return <p className="text-center type-caption">That code expired. Try again for a new one.</p>
  if (phase.kind === 'failed')
    return (
      <p role="alert" className="text-center text-xs text-destructive">
        {phase.message}
      </p>
    )
  return null
}
