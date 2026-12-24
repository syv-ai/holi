import { useCallback, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { useAtomValue } from 'jotai'
import { ImageOff } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  canvasFor,
  mailFrameDocument,
  openableLink,
  useMailPalette,
  type MailPalette,
} from './mail-frame'
import { messageOf } from './google-errors'
import { sanitizeMailHtml } from './mail-html'
import { useRemoteContent, type RemoteContentIdentity } from './mail-images'
import {
  activeRemoteAtom,
  activeRemoteRevisionValueAtom,
  matchHotkey,
  openExternal,
  registerHostHintAdapter,
} from '@/plugin-api'
import { createMailHintAdapter } from './mail-hints'

interface SandboxedHtmlProps {
  html: string
  label: string
  identity?: RemoteContentIdentity
  hintScope?: string
  mailHints?: boolean
  inlineImages?: Record<string, { mimeType: string; data: string }>
}

const NO_IDENTITY: RemoteContentIdentity = { key: null, sender: null }

export function SandboxedHtml({
  html,
  label,
  identity = NO_IDENTITY,
  hintScope = '',
  mailHints = false,
  inlineImages,
}: SandboxedHtmlProps): React.JSX.Element {
  const remote = useRemoteContent(identity)
  const activeRemote = useAtomValue(activeRemoteAtom)
  const activeRemoteRevision = useAtomValue(activeRemoteRevisionValueAtom)
  const [localAllowance, setLocalAllowance] = useState<{
    remote: string | null
    key: string | null
    html: string
  } | null>(null)
  const allowedLocally =
    identity.key === null &&
    localAllowance?.remote === activeRemote &&
    localAllowance.key === identity.key &&
    localAllowance.html === html
  const allowRemoteContent = remote.allowed || allowedLocally

  const themed = useMailPalette()
  const sanitized = useMemo(
    () => sanitizeMailHtml(html, { allowRemoteContent, inlineImages }),
    [html, allowRemoteContent, inlineImages],
  )
  const palette = useMemo(() => canvasFor(html, themed), [html, themed])

  const [imageError, setImageError] = useState<string | null>(null)
  const [savingChoice, setSavingChoice] = useState(false)
  const [retry, setRetry] = useState<(() => Promise<void>) | null>(null)
  const loadOnce = () => {
    if (identity.key === null) setLocalAllowance({ remote: activeRemote, key: identity.key, html })
    remote.allowOnce()
  }
  const saveChoice = async (action: () => Promise<void>) => {
    setRetry(() => action)
    setSavingChoice(true)
    setImageError(null)
    try {
      await action()
      setRetry(null)
    } catch (cause) {
      setImageError(messageOf(cause, 'Could not save image preference.'))
    } finally {
      setSavingChoice(false)
    }
  }

  return (
    <>
      {sanitized.blockedRemoteCount > 0 && (
        <div className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md bg-secondary px-2 py-1 type-caption">
          <ImageOff className="size-3.5" />
          <span className="min-w-0 flex-1">
            Images blocked — loading them tells the sender you opened this.
          </span>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="shrink-0"
            onClick={loadOnce}
            disabled={savingChoice || remote.pending}
          >
            Load images
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="shrink-0"
            onClick={() => void saveChoice(remote.allowAllSenders)}
            disabled={savingChoice || remote.pending}
          >
            Always from all senders
          </Button>
          {}
          {imageError !== null && (
            <span role="status" className="flex items-center gap-1">
              {imageError}
              {retry !== null && (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => void saveChoice(retry)}
                  disabled={savingChoice || remote.pending}
                >
                  Retry
                </Button>
              )}
            </span>
          )}
          {remote.sender !== null && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="shrink-0"
              onClick={() => void saveChoice(remote.allowSenderAlways)}
              disabled={savingChoice || remote.pending}
            >
              Always from this sender
            </Button>
          )}
        </div>
      )}
      <HtmlFrame
        html={sanitized.html}
        css={sanitized.css}
        palette={palette}
        allowRemoteContent={allowRemoteContent}
        label={label}
        hintScope={`${activeRemote ?? 'no-vault'}:${activeRemoteRevision}:${identity.key ?? 'anonymous'}:${hintScope}`}
        mailHints={mailHints}
      />
    </>
  )
}

interface HtmlFrameProps {
  html: string
  css: string
  palette: MailPalette
  allowRemoteContent: boolean
  label: string
  hintScope: string
  mailHints: boolean
}

function HtmlFrame({
  html,
  css,
  palette,
  allowRemoteContent,
  label,
  hintScope,
  mailHints,
}: HtmlFrameProps): React.JSX.Element {
  const ref = useRef<HTMLIFrameElement>(null)
  const [frame, setFrame] = useState<HTMLIFrameElement | null>(null)
  const generation = useRef(0)
  const scopeRef = useRef(hintScope)
  if (scopeRef.current !== hintScope) {
    scopeRef.current = hintScope
    generation.current += 1
  }
  const [height, setHeight] = useState(0)
  const setFrameRef = useCallback((element: HTMLIFrameElement | null) => {
    ref.current = element
    setFrame(element)
  }, [])

  useLayoutEffect(() => {
    const document_ = frame?.contentDocument
    if (document_ == null) return

    generation.current += 1
    document_.open()
    document_.write(mailFrameDocument({ html, css, palette, allowRemoteContent }))
    document_.close()

    const onClick = (event: MouseEvent) => {
      const anchor = (event.target as Element | null)?.closest('a[href]')
      if (anchor == null) return
      event.preventDefault()
      const href = openableLink(anchor.getAttribute('href'))
      if (href !== null) openExternal(href)
    }
    document_.addEventListener('click', onClick)

    const measure = () =>
      setHeight(
        Math.max(
          document_.documentElement.scrollHeight,
          document_.body.scrollHeight,
          document_.body.offsetHeight,
        ),
      )
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(document_.body)
    document_.addEventListener('load', measure, true)

    const onFrameKeyDown = (event: KeyboardEvent) => {
      if (mailHints && matchHotkey(event, '⌘F')) {
        event.preventDefault()
        frame?.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: event.key,
            metaKey: event.metaKey,
            ctrlKey: event.ctrlKey,
            bubbles: true,
          }),
        )
        return
      }
      const target = event.target
      if (
        !mailHints ||
        event.key.toLowerCase() !== 'f' ||
        event.isComposing ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        (target instanceof document_.defaultView!.Element &&
          target.closest('input,textarea,select,[contenteditable]') !== null)
      )
        return
      const forwarded = new KeyboardEvent('keydown', {
        key: event.key,
        code: event.code,
        repeat: event.repeat,
        shiftKey: event.shiftKey,
        bubbles: true,
        cancelable: true,
      })
      if (frame?.dispatchEvent(forwarded) === false) event.preventDefault()
    }
    document_.addEventListener('keydown', onFrameKeyDown)

    return () => {
      document_.removeEventListener('click', onClick)
      document_.removeEventListener('load', measure, true)
      document_.removeEventListener('keydown', onFrameKeyDown)
      observer.disconnect()
    }
  }, [frame, html, css, palette, allowRemoteContent, mailHints])

  useLayoutEffect(() => {
    const currentFrame = frame
    const document_ = currentFrame?.contentDocument
    if (currentFrame == null || document_ == null) return

    let savedRange: Range | null = null
    const visible = () =>
      currentFrame.isConnected &&
      currentFrame.closest('[hidden],[inert],[aria-hidden="true"]') === null
    let wasVisible = visible()
    const rememberSelection = () => {
      if (!visible()) return
      const selection = document_.getSelection()
      savedRange = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null
    }
    const restoreSelection = () => {
      const isVisible = visible()
      if (!wasVisible && isVisible && savedRange?.startContainer.isConnected) {
        const range = savedRange
        requestAnimationFrame(() => {
          if (
            !visible() ||
            currentFrame.contentDocument !== document_ ||
            !range.startContainer.isConnected
          )
            return
          const selection = document_.getSelection()
          selection?.removeAllRanges()
          selection?.addRange(range)
        })
      }
      wasVisible = isVisible
    }
    const observer = new MutationObserver(restoreSelection)
    observer.observe(currentFrame.ownerDocument.documentElement, {
      subtree: true,
      attributes: true,
      attributeFilter: ['hidden', 'inert', 'aria-hidden'],
    })
    document_.addEventListener('selectionchange', rememberSelection)
    return () => {
      observer.disconnect()
      document_.removeEventListener('selectionchange', rememberSelection)
    }
  }, [frame])

  useLayoutEffect(() => {
    if (!mailHints || frame === null) return
    const adapter = createMailHintAdapter({
      frame,
      generation: () => generation.current,
      scope: () => scopeRef.current,
    })
    return registerHostHintAdapter(frame, adapter)
  }, [frame, hintScope, mailHints])

  return (
    <iframe
      ref={setFrameRef}
      key={allowRemoteContent ? 'remote-allowed' : 'remote-blocked'}
      sandbox="allow-same-origin"
      aria-label={label}
      className="block h-(--frame-height) w-full rounded-md border-0"
      style={{ '--frame-height': `${height}px` } as CSSProperties}
    />
  )
}
