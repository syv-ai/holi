import { Fragment, type ReactNode } from 'react'
import { useAtomValue, useSetAtom } from 'jotai'

import {
  Breadcrumb,
  BreadcrumbEllipsis,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { basename } from '@/lib/tree-paths'
import { revealInFilesAtom } from '@/state/reveal-in-files'
import { activeRemoteAtom } from '@/state/vaults'

/** Folders shown before the middle ones fold into "…". */
const MAX_FOLDERS = 2

/** Every folder above `path`, outermost first: `a/b/c.md` is `a`, `a/b`. */
function foldersAbove(path: string): string[] {
  const parts = path.split('/').slice(0, -1)
  return parts.map((_, index) => parts.slice(0, index + 1).join('/'))
}

/**
 * Where a vault file sits: each folder above it and then `current`, the view's
 * title, as its heading. The vault itself is never a crumb: every path in
 * the view is in it, so naming it says nothing. A folder reveals its
 * row in the files tree. Past two folders the middle ones fold into a menu,
 * and below a 512px header only the title is left.
 */
export function VaultBreadcrumb({ path, current }: { path: string; current: ReactNode }) {
  const remote = useAtomValue(activeRemoteAtom)
  const reveal = useSetAtom(revealInFilesAtom)
  const folders = foldersAbove(path)
  const folded = folders.length > MAX_FOLDERS ? folders.slice(1, -1) : []
  const shown = folded.length > 0 ? [folders[0]!, folders.at(-1)!] : folders

  const folder = (dir: string) => (
    <Button
      type="button"
      variant="section"
      size="inline"
      className="max-w-40 min-w-0 shrink text-sm whitespace-nowrap"
      onClick={() => reveal({ path: dir, directory: true, remote })}
    >
      <span className="truncate">{basename(dir)}</span>
    </Button>
  )
  // The folders give way in a narrow pane.
  const trail = 'hidden @lg/view-header:inline-flex'

  return (
    <Breadcrumb className="min-w-0">
      <BreadcrumbList className="flex-nowrap">
        {shown.map((dir, index) => (
          <Fragment key={dir}>
            <BreadcrumbItem className={`${trail} min-w-0`}>{folder(dir)}</BreadcrumbItem>
            <BreadcrumbSeparator className={`${trail} shrink-0`} />
            {index === 0 && folded.length > 0 ? (
              <>
                <BreadcrumbItem className={`${trail} shrink-0`}>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        type="button"
                        variant="section"
                        size="inline"
                        aria-label="More folders"
                      >
                        <BreadcrumbEllipsis />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start">
                      {folded.map((dir) => (
                        <DropdownMenuItem
                          key={dir}
                          onSelect={() => reveal({ path: dir, directory: true, remote })}
                        >
                          {basename(dir)}
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </BreadcrumbItem>
                <BreadcrumbSeparator className={`${trail} shrink-0`} />
              </>
            ) : null}
          </Fragment>
        ))}
        <BreadcrumbItem className="min-w-0 flex-1">
          <h1 className="min-w-0 truncate">
            <BreadcrumbPage className="font-medium">{current}</BreadcrumbPage>
          </h1>
        </BreadcrumbItem>
      </BreadcrumbList>
    </Breadcrumb>
  )
}
