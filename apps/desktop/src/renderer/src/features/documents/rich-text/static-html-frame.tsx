import { useEffect, useRef, useState } from 'react'
import { useAtomValue } from 'jotai'
import { activeModeAtom } from '@/state/color-scheme'
import { ErrorState } from '@/composites/empty-state'
import DOMPurify from 'dompurify'

const policy =
  "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src 'none'; font-src 'none'; media-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"

export function StaticHtmlFrame({ source, label }: { source: string; label: string }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const mode = useAtomValue(activeModeAtom)
  const [error, setError] = useState(false)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    setError(false)
    try {
      const element = frame.current
      const doc = element?.contentDocument
      if (!element || !doc) return
      element.removeAttribute('srcdoc')
      doc.open()
      doc.write(
        `<!doctype html><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html{color-scheme:light dark;font:14px system-ui;color:CanvasText;background:Canvas}body{margin:0;overflow-wrap:anywhere}#root{padding:12px}</style><div id="root"></div>`,
      )
      doc.close()
      const root = doc.getElementById('root')
      if (!root || !doc.defaultView) return
      element.dataset.state = source.trim() ? 'loading' : 'empty'
      element.dataset.ready = 'false'
      if (!source.trim()) {
        root.textContent = 'No HTML to preview.'
        return
      }
      const template = doc.createElement('template')
      template.innerHTML = source
      const purifier = DOMPurify(doc.defaultView)
      const fragment = purifier.sanitize(template.content, {
        RETURN_DOM_FRAGMENT: true,
        ADD_TAGS: ['use'],
        FORBID_TAGS: [
          'script',
          'form',
          'input',
          'button',
          'textarea',
          'select',
          'option',
          'iframe',
          'object',
          'embed',
          'base',
          'meta',
          'link',
          'template',
          'foreignObject',
          'animate',
          'animateMotion',
          'animateTransform',
          'set',
        ],
        FORBID_ATTR: [
          'srcdoc',
          'xml:base',
          'target',
          'download',
          'ping',
          'autofocus',
          'contenteditable',
        ],
        ALLOW_UNKNOWN_PROTOCOLS: false,
      })
      for (const link of fragment.querySelectorAll('a, area')) {
        link.removeAttribute('href')
        link.removeAttribute('xlink:href')
      }
      for (const node of fragment.querySelectorAll('*')) {
        for (const attribute of ['src', 'poster', 'action', 'formaction'])
          node.removeAttribute(attribute)
        for (const attribute of ['href', 'xlink:href']) {
          const value = node.getAttribute(attribute)
          if (value && !value.startsWith('#')) node.removeAttribute(attribute)
        }
      }
      root.replaceChildren(fragment)
      doc.documentElement.style.colorScheme = mode
      doc.body.style.color = getComputedStyle(element).color
      doc.body.style.backgroundColor = getComputedStyle(element).backgroundColor
      if (!root.textContent?.trim() && !root.querySelector('svg, img, hr, table, canvas')) {
        root.append(doc.createTextNode('No static content to preview.'))
      }
      let previousHeight = 0
      const resize = () => {
        const height = Math.min(800, Math.max(100, root.scrollHeight))
        if (height !== previousHeight) {
          previousHeight = height
          element.style.height = `${height}px`
        }
      }
      const observer = new ResizeObserver(resize)
      observer.observe(root)
      resize()
      element.dataset.state = 'ready'
      element.dataset.ready = 'true'
      const cancel = (event: Event) => event.preventDefault()
      doc.addEventListener('click', cancel)
      doc.addEventListener('auxclick', cancel)
      return () => {
        observer.disconnect()
        doc.removeEventListener('click', cancel)
        doc.removeEventListener('auxclick', cancel)
        delete element.dataset.ready
        delete element.dataset.state
      }
    } catch {
      setError(true)
    }
  }, [source, mode, retry])
  return (
    <div>
      {error && (
        <ErrorState compact title="HTML preview failed" onRetry={() => setRetry(retry + 1)} />
      )}
      <iframe
        ref={frame}
        aria-label={label}
        sandbox="allow-same-origin"
        className="w-full rounded-md border bg-background"
      />
    </div>
  )
}
