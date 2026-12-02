/**
 * The document's menu, after the rich-text block's page actions: the page's
 * layout (full width, small text), a Holi link to the document
 * (docs/features/holi-links.md) and Copy as Markdown or HTML, Set as front page, then Start
 * session with this context and Create vault app. Copy Holi link and Create
 * vault app are the actions a note's row menu in the file tree has too, drawn
 * from one definition (`NOTE_ACTIONS`).
 * Narrow panes offer the heading-link action here because the block gutter is
 * not laid out there; wider panes keep it beside the heading.
 * A copy confirms in place on its item; only a failure toasts.
 */
import type { Editor } from '@tiptap/react'
import { MoreHorizontalIcon } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { DropdownMenuActions } from '@/composites/menu-actions'
import { useFrontPageMenu } from '@/features/shell/use-front-page'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { startSessionLabel } from '@/state/agents-slots'
import { NOTE_ACTIONS } from '@/state/document-runs'
import { tabKey } from '@/state/tab-descriptor'
import { useRichTextSelector } from './rich-text/rich-text-state'

import { useCopied } from './use-copied'

const { copyLink: COPY_LINK, createVaultApp: CREATE_VAULT_APP } = NOTE_ACTIONS

/** What the upgrade trades, said where it is offered. */
const MDX_EXPLAINED =
  'MDX is Markdown that can also hold components and code. The note becomes a .mdx source file, edited as text with its syntax checked. Downgrade to Markdown brings it back while it uses nothing only MDX reads.'

type CopyFormat = 'markdown' | 'html' | 'link' | 'heading-link'

export interface DocumentActionsProps {
  editor: Editor | null
  /** The document's vault path: what Set as front page keeps. */
  path: string
  /** The file as it is saved: Copy as Markdown copies this, frontmatter and all. */
  markdown: () => string
  fullWidth: boolean
  smallText: boolean
  onFullWidthChange: (fullWidth: boolean) => void
  onSmallTextChange: (smallText: boolean) => void
  /** Null while an agent run is already going, there is no agent, this
   *  machine's agent is not yet known, or the note cannot have an app. */
  onCreateVaultApp: (() => void) | null
  /** A new agent session with this document as its context; null when no
   *  agent can start one. */
  onStartSession?: (() => void) | null
  /** Explicitly move an eligible Markdown note to its inert `.mdx` source editor. */
  onUpgradeToMdx?: (() => void) | null
  /** The document's Holi link; null for a file a teammate could not open
   *  (a local file). */
  holiLink?: (() => string) | null
  /** The current heading's Holi link; null for an unlinkable document. */
  headingLink?: (() => string | null) | null
  compact?: boolean
}

export function DocumentActions({
  editor,
  path,
  markdown,
  fullWidth,
  smallText,
  onFullWidthChange,
  onSmallTextChange,
  onCreateVaultApp,
  onStartSession = null,
  onUpgradeToMdx = null,
  holiLink = null,
  headingLink = null,
  compact = false,
}: DocumentActionsProps) {
  const { copied, copy } = useCopied<CopyFormat>()
  const frontPage = useFrontPageMenu(tabKey({ kind: 'doc', path }))
  const currentHeadingLink = useRichTextSelector(editor, (current) =>
    current && headingLink ? headingLink() : null,
  )

  function copyAs(format: CopyFormat) {
    if (!editor) return
    const value =
      format === 'html' ? editor.getHTML() : format === 'link' ? holiLink?.() : markdown()
    void copy(format, value)
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label="Document actions">
          <MoreHorizontalIcon aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuGroup>
          <DropdownMenuCheckboxItem
            checked={fullWidth}
            onCheckedChange={onFullWidthChange}
            onSelect={(event) => event.preventDefault()}
          >
            Full width
          </DropdownMenuCheckboxItem>
          <DropdownMenuCheckboxItem
            checked={smallText}
            onCheckedChange={onSmallTextChange}
            onSelect={(event) => event.preventDefault()}
          >
            Small text
          </DropdownMenuCheckboxItem>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          {headingLink && compact ? (
            <DropdownMenuItem
              onSelect={(event) => event.preventDefault()}
              disabled={!editor || !currentHeadingLink}
              onClick={() => void copy('heading-link', currentHeadingLink)}
            >
              {copied === 'heading-link' ? 'Copied' : 'Copy link to heading'}
            </DropdownMenuItem>
          ) : null}
          {holiLink ? (
            // Stays open, so the swap to Copied is seen where it was clicked.
            <DropdownMenuItem
              onSelect={(event) => event.preventDefault()}
              disabled={!editor}
              onClick={() => copyAs('link')}
            >
              {copied === 'link' ? 'Copied' : COPY_LINK.label}
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuSub>
            <DropdownMenuSubTrigger disabled={!editor}>Copy as</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuItem
                onSelect={(event) => event.preventDefault()}
                onClick={() => copyAs('markdown')}
              >
                {copied === 'markdown' ? 'Copied' : 'Markdown'}
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={(event) => event.preventDefault()}
                onClick={() => copyAs('html')}
              >
                {copied === 'html' ? 'Copied' : 'HTML'}
              </DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </DropdownMenuGroup>
        {onUpgradeToMdx ? (
          <>
            <DropdownMenuSeparator />
            <Tooltip>
              <TooltipTrigger asChild>
                <DropdownMenuItem disabled={!editor} onClick={onUpgradeToMdx}>
                  Upgrade to MDX
                </DropdownMenuItem>
              </TooltipTrigger>
              <TooltipContent
                side="left"
                title="Upgrade to MDX"
                body={MDX_EXPLAINED}
                aria-label={`Upgrade to MDX. ${MDX_EXPLAINED}`}
              />
            </Tooltip>
          </>
        ) : null}
        {frontPage !== null ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuActions actions={[frontPage]} />
          </>
        ) : null}
        <DropdownMenuSeparator />
        {onStartSession ? (
          <DropdownMenuItem onClick={onStartSession}>{startSessionLabel(1)}</DropdownMenuItem>
        ) : null}
        <DropdownMenuItem disabled={onCreateVaultApp === null} onClick={() => onCreateVaultApp?.()}>
          {CREATE_VAULT_APP.label}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
