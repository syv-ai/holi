import { useAtomValue } from 'jotai'
import { useLayoutEffect, useRef, useState } from 'react'
import { ErrorState } from '@/composites/empty-state'
import { activeModeAtom } from '@/plugin-api'
import { followLink, forwardShortcuts, inertFrameDocument } from './inert-frame'
import { ReaderLoading } from './reader-pane'

export function themeColour(
  token: '--muted' | '--background' | '--foreground' | '--primary',
): string {
  return getComputedStyle(document.documentElement).getPropertyValue(token).trim()
}

const canvasColour = () => themeColour('--muted') || 'gray'

interface FrameProps {
  label: string
  css?: string
  draw: (body: HTMLElement, signal: AbortSignal) => Promise<void>
  onInternalLink?: (href: string, doc: Document) => void
  generation: number
  presented(generation: number): void
  failed(generation: number, message?: string): void
  retry(): void
}

export function InertFrame({
  failure,
  ...frame
}: FrameProps & {
  failure: string
}) {
  const [error, setError] = useState<string | null>(null)
  if (error !== null) return <ErrorState title={failure} message={error} onRetry={frame.retry} />
  return <Frame {...frame} onError={setError} />
}

function Frame({
  label,
  css,
  draw,
  onInternalLink,
  onError,
  generation,
  presented,
  failed,
}: FrameProps & {
  onError: (message: string) => void
  generation: number
  presented(generation: number): void
  failed(generation: number, message?: string): void
}) {
  const ref = useRef<HTMLIFrameElement>(null)
  const mode = useAtomValue(activeModeAtom)
  const [drawn, setDrawn] = useState(false)
  const drawRef = useRef(draw)
  const cssRef = useRef(css)
  const internalRef = useRef(onInternalLink)
  const errorRef = useRef(onError)
  const failedRef = useRef(failed)
  const generationRef = useRef(generation)
  failedRef.current = failed
  generationRef.current = generation

  useLayoutEffect(() => {
    const frame = ref.current
    const doc = frame?.contentDocument
    if (frame == null || doc == null) return
    doc.open()
    doc.write(inertFrameDocument({ css: cssRef.current, background: canvasColour() }))
    doc.close()

    const onCapturedClick = (event: MouseEvent) => {
      if ((event.target as Element | null)?.closest?.('a, area') == null) return
      event.stopPropagation()
      followLink(event, (href) => internalRef.current?.(href, doc))
    }
    doc.addEventListener('click', onCapturedClick, true)

    const unforward = forwardShortcuts(doc, frame)

    const abort = new AbortController()
    drawRef.current(doc.body, abort.signal).then(
      () => {
        if (!abort.signal.aborted) setDrawn(true)
      },
      (err: unknown) => {
        if (!abort.signal.aborted) {
          const message = err instanceof Error ? err.message : String(err)
          failedRef.current(generationRef.current, message)
          errorRef.current(message)
        }
      },
    )
    return () => {
      abort.abort()
      doc.removeEventListener('click', onCapturedClick, true)
      unforward()
    }
  }, [])

  useLayoutEffect(() => {
    if (drawn) presented(generation)
  }, [drawn, generation, presented])

  useLayoutEffect(() => {
    const root = ref.current?.contentDocument?.documentElement
    if (root == null) return
    const colour = canvasColour()
    root.style.background = colour
    root.ownerDocument.body.style.background = colour
  }, [mode])

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <iframe
        ref={ref}
        sandbox="allow-same-origin"
        aria-label={label}
        className={`block min-h-0 w-full flex-1 border-0 ${drawn ? '' : 'invisible'}`}
      />
      {!drawn && (
        <div className="absolute inset-0 flex flex-col">
          <ReaderLoading />
        </div>
      )}
    </div>
  )
}
