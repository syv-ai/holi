import { useRef } from 'react'
import type { Editor } from '@tiptap/react'
import { useAtomValue } from 'jotai'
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
import { NOTE_ACTIONS } from '@/state/document-runs'
import { runningPluginsAtom } from '@/state/plugins'
import { tabKey } from '@/state/tab-descriptor'
import { useRichTextSelector } from './rich-text/rich-text-state'

import { useCopied } from './use-copied'

const { copyLink: COPY_LINK, createVaultApp: CREATE_VAULT_APP } = NOTE_ACTIONS

const MDX_EXPLAINED =
  'MDX is Markdown that can also hold components and code. The note becomes a .mdx source file, edited as text with its syntax checked. Downgrade to Markdown brings it back while it uses nothing only MDX reads.'

type CopyFormat = 'markdown' | 'html' | 'link' | 'heading-link'

export interface DocumentActionsProps {
  editor: Editor | null
  path: string
  markdown: () => string
  fullWidth: boolean
  smallText: boolean
  onFullWidthChange: (fullWidth: boolean) => void
  onSmallTextChange: (smallText: boolean) => void
  onCreateVaultApp: (() => void) | null
  onUpgradeToMdx?: (() => void) | null
  holiLink?: (() => string) | null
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
  onUpgradeToMdx = null,
  holiLink = null,
  headingLink = null,
  compact = false,
}: DocumentActionsProps) {
  const pendingAction = useRef<(() => void) | null>(null)
  const documentActionPlugins = useAtomValue(runningPluginsAtom).flatMap(
    ({ info, documentActions }) => (documentActions ? [{ info, documentActions }] : []),
  )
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
      <DropdownMenuContent
        align="end"
        className="w-56"
        onCloseAutoFocus={(event) => {
          const action = pendingAction.current
          pendingAction.current = null
          if (action) {
            event.preventDefault()
            action()
          }
        }}
      >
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
        <DropdownMenuItem disabled={onCreateVaultApp === null} onClick={() => onCreateVaultApp?.()}>
          {CREATE_VAULT_APP.label}
        </DropdownMenuItem>
        {documentActionPlugins.length > 0 ? (
          <>
            <DropdownMenuSeparator />
            {documentActionPlugins.map(({ info, documentActions: Actions }) => (
              <Actions
                key={info.id}
                path={path}
                afterClose={(action) => {
                  pendingAction.current = action
                }}
              />
            ))}
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
