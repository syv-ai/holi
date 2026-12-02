import { useState } from 'react'
import { useAtomValue, useSetAtom } from 'jotai'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { claimsAtom } from '@/state/plugins'
import { activeRemoteAtom, moveNotesAtom, snapshotAtom } from '@/state/vaults'

import { mdxDowngradeMove, type MdxOnlySyntax } from '../documents/upgrade-mdx'

const BLOCKED_BY: Record<MdxOnlySyntax, string> = {
  esm: 'an import or export',
  jsx: 'a component',
  expression: 'a {…} expression',
}

/**
 * Upgrade to MDX's way back: the file moves to its `.md` name and opens as a
 * note again. Absent where the upgrade would not have been offered for that
 * note; off, saying why, while the text uses something only MDX reads.
 */
export function MdxDowngradeButton({
  path,
  syntax,
}: {
  path: string
  /** The first MDX-only construct in the text as typed, or null. */
  syntax: MdxOnlySyntax | null
}) {
  const remote = useAtomValue(activeRemoteAtom)
  const snapshot = useAtomValue(snapshotAtom)
  const claims = useAtomValue(claimsAtom)
  const moveNotes = useSetAtom(moveNotesAtom)
  const [pending, setPending] = useState(false)
  const move = mdxDowngradeMove(path, snapshot, claims)
  if (move === null || remote === null) return null

  const blocked = syntax !== null
  const reason = blocked
    ? `This file uses ${BLOCKED_BY[syntax]}, which only MDX reads. Remove it to downgrade.`
    : 'Opens it as a formatted note again, as a .md file.'
  async function downgrade() {
    if (blocked || pending || move === null || remote === null) return
    setPending(true)
    try {
      await moveNotes({ moves: [move], expectedRemote: remote })
    } catch (error) {
      toast.error('Could not downgrade to Markdown.', {
        description: error instanceof Error ? error.message : String(error),
      })
    } finally {
      setPending(false)
    }
  }

  return (
    <Tooltip>
      {/* The span carries the tooltip: an aria-disabled button takes no pointer. */}
      <TooltipTrigger asChild>
        <span className="ms-auto flex shrink-0">
          <Button
            variant="ghost"
            size="sm"
            aria-disabled={blocked || pending || undefined}
            aria-busy={pending || undefined}
            onClick={() => void downgrade()}
          >
            {pending ? <Spinner aria-hidden="true" /> : null}
            {pending ? 'Downgrading…' : 'Downgrade to Markdown'}
          </Button>
        </span>
      </TooltipTrigger>
      <TooltipContent
        title="Downgrade to Markdown"
        body={reason}
        aria-label={`Downgrade to Markdown. ${reason}`}
      />
    </Tooltip>
  )
}
