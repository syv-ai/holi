import { useAtom, useAtomValue } from 'jotai'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Coffee,
  ListTree,
  Monitor,
  Moon,
  Sun,
} from 'lucide-react'
import { ErrorState } from '@/composites/empty-state'
import { IconButton } from '@/composites/icon-button'
import { PaneToolbar } from '@/composites/pane-toolbar'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { activeModeAtom, activeRemoteAtom } from '@/plugin-api'
import { checkBookArchive } from './archive-size'
import { closeBook, guardChapters } from './epub-chapters'
import { forgetPosition, readPosition, savePosition } from './epub-positions'
import { startReading } from './epub-start'
import {
  READING_THEME_LABELS,
  nextReadingTheme,
  readingThemeAtom,
  readingThemeCss,
  type ReadingTheme,
} from './epub-themes'
import { followLink, forwardShortcuts, openOutside, withInertPolicy } from './inert-frame'
import { themeColour } from './inert-frame-host'
import { ReaderLoading } from './reader-pane'
import type { Book, Relocation, TocItem, View } from './vendor/foliate/view.js'

const CHAPTER_TYPES = new Set(['application/xhtml+xml', 'text/html'])

function bookStyles(theme: ReadingTheme, mode: string): string {
  return readingThemeCss(theme, {
    mode,
    foreground: themeColour('--foreground'),
    primary: themeColour('--primary'),
  })
}

const THEME_ICONS = { light: Sun, sepia: Coffee, dark: Moon, app: Monitor, book: BookOpen }

export function EpubView({
  bytes,
  name,
  path,
  generation,
  presented,
  failed,
  retry,
}: {
  bytes: Uint8Array<ArrayBuffer>
  name: string
  path: string
  generation: number
  presented(generation: number): void
  failed(generation: number, message?: string): void
  retry(): void
}) {
  const remote = useAtomValue(activeRemoteAtom)
  const host = useRef<HTMLDivElement>(null)
  const viewRef = useRef<View | null>(null)
  const mode = useAtomValue(activeModeAtom)
  const [theme, setTheme] = useAtom(readingThemeAtom)
  const stylesRef = useRef('')
  stylesRef.current = bookStyles(theme, mode)
  const [state, setState] = useState<'opening' | 'open' | { error: string }>('opening')
  const [toc, setToc] = useState<readonly TocItem[]>([])
  const [chapter, setChapter] = useState<string | null>(null)
  const [fraction, setFraction] = useState(0)

  useEffect(() => {
    const parent = host.current
    if (parent === null) return
    let live = true
    let view: View | null = null
    let opened: Book | null = null
    const forwarders = new Map<Document, () => void>()
    setState('opening')
    void (async () => {
      try {
        await checkBookArchive(bytes)
        if (!live) return
        const { makeBook } = await import('./vendor/foliate/view.js')
        const book: Book = await makeBook(new File([bytes], name, { type: 'application/epub+zip' }))
        opened = book
        if (!live) {
          book.destroy()
          return
        }
        guardChapters(book)
        book.transformTarget?.addEventListener('load', (event) => {
          const detail = (event as CustomEvent<{ isScript: boolean; allow: boolean }>).detail
          if (detail.isScript) detail.allow = false
        })
        book.transformTarget?.addEventListener('data', (event) => {
          const detail = (event as CustomEvent<{ type: string; data: unknown }>).detail
          if (!CHAPTER_TYPES.has(detail.type)) return
          const type = detail.type as 'application/xhtml+xml' | 'text/html'
          detail.data = Promise.resolve(detail.data).then((markup) =>
            withInertPolicy(String(markup), type),
          )
        })
        if (!live) return
        view = document.createElement('foliate-view') as View
        view.className = 'block min-h-0 flex-1'
        view.addEventListener('external-link', (event) => {
          event.preventDefault()
          openOutside((event as CustomEvent<{ href_: string }>).detail.href_)
        })
        view.addEventListener('relocate', (event) => {
          const detail = (event as CustomEvent<Relocation>).detail
          setFraction(detail.fraction)
          setChapter(detail.tocItem?.label ?? null)
          if (remote !== null && detail.cfi) savePosition(remote, path, detail.cfi)
        })
        view.addEventListener('load', (event) => {
          const { doc } = (event as CustomEvent<{ doc: Document }>).detail
          for (const [old, undo] of forwarders)
            if (old.defaultView === null) {
              undo()
              forwarders.delete(old)
            }
          forwarders.set(doc, forwardShortcuts(doc, parent))
          doc.addEventListener('keydown', (key) => turnPage(view, key))
          doc.addEventListener(
            'click',
            (click) => {
              if ((click.target as Element | null)?.closest?.('a[href]') == null) followLink(click)
            },
            true,
          )
        })
        parent.append(view)
        viewRef.current = view
        await view.open(book)
        view.renderer.setStyles?.(stylesRef.current)
        await startReading(view, remote === null ? undefined : readPosition(remote, path), () => {
          if (live && remote !== null) forgetPosition(remote, path)
        })
        if (!live) return
        if (parent.childElementCount === 0) throw new Error('The book’s first page didn’t load.')
        setToc(book.toc ?? [])
        setState('open')
      } catch (err) {
        if (live) {
          const message = err instanceof Error ? err.message : String(err)
          failed(generation, message)
          setState({ error: message })
        }
      }
    })()
    return () => {
      live = false
      for (const undo of forwarders.values()) undo()
      closeBook(view, opened)
      viewRef.current = null
    }
  }, [bytes, name, path, remote, generation, presented, failed])

  useEffect(() => {
    viewRef.current?.renderer?.setStyles?.(bookStyles(theme, mode))
  }, [theme, mode])

  useLayoutEffect(() => {
    if (state === 'open' && host.current?.childElementCount) presented(generation)
  }, [state, generation, presented])

  if (typeof state === 'object')
    return (
      <ErrorState
        title="This book didn’t open"
        message={state.error}
        onRetry={() => {
          setState('opening')
          retry()
        }}
      />
    )

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.currentTarget.contains(event.target as Node))
          turnPage(viewRef.current, event.nativeEvent)
      }}
    >
      <PaneToolbar>
        {toc.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton label="Contents">
                <ListTree />
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" size="wide">
              <TocEntries items={toc} go={(href) => quietly(viewRef.current?.goTo(href))} />
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <span className="min-w-0 flex-1 truncate type-label">{chapter ?? name}</span>
        <span className="type-caption tabular-nums">{Math.round(fraction * 100)}%</span>
        <ThemeButton theme={theme} onNext={() => setTheme(nextReadingTheme(theme))} />
        <IconButton label="Previous page" onClick={() => quietly(viewRef.current?.goLeft())}>
          <ChevronLeft />
        </IconButton>
        <IconButton label="Next page" onClick={() => quietly(viewRef.current?.goRight())}>
          <ChevronRight />
        </IconButton>
      </PaneToolbar>
      {state === 'opening' && <ReaderLoading />}
      <div ref={host} className={state === 'open' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'} />
    </div>
  )
}

function turnPage(view: View | null, event: KeyboardEvent): void {
  if (view === null || event.metaKey || event.ctrlKey || event.altKey) return
  if (event.key === 'ArrowLeft') quietly(view.goLeft())
  else if (event.key === 'ArrowRight') quietly(view.goRight())
}

function quietly(turn: Promise<unknown> | undefined): void {
  void turn?.catch(() => {})
}

function TocEntries({ items, go }: { items: readonly TocItem[]; go: (href: string) => void }) {
  return items.map((item, i) =>
    item.subitems != null && item.subitems.length > 0 ? (
      <DropdownMenuSub key={`${item.href}-${i}`}>
        <DropdownMenuSubTrigger>{item.label}</DropdownMenuSubTrigger>
        <DropdownMenuSubContent size="wide">
          <DropdownMenuItem onSelect={() => go(item.href)}>{item.label}</DropdownMenuItem>
          <TocEntries items={item.subitems} go={go} />
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    ) : (
      <DropdownMenuItem key={`${item.href}-${i}`} onSelect={() => go(item.href)}>
        {item.label}
      </DropdownMenuItem>
    ),
  )
}

function ThemeButton({ theme, onNext }: { theme: ReadingTheme; onNext: () => void }) {
  const Icon = THEME_ICONS[theme]
  const next = READING_THEME_LABELS[nextReadingTheme(theme)]
  return (
    <IconButton
      label={`Theme: ${READING_THEME_LABELS[theme]}`}
      tooltip={`Theme: ${READING_THEME_LABELS[theme]}. Click for ${next}`}
      onClick={onNext}
    >
      <Icon />
    </IconButton>
  )
}
