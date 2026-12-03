import { CodeBlock, CodeBlockContent } from '@/components/ui/code-block/code-block'
import { EmptyState } from '@/composites/empty-state'
import { codeLanguage } from '@/editor/languages'
import { basename } from '@/lib/tree-paths'

import { lineDiff } from './line-diff'

export const HIGHLIGHT_LIMIT = 300_000

export function TextDiff({
  path,
  before,
  after,
  label,
  summary,
}: {
  path: string
  before: string
  after: string
  label: string
  summary: string
}) {
  if (before === after) {
    return (
      <EmptyState
        title="These revisions are unchanged"
        description="The file has the same contents at both commits."
      />
    )
  }

  const diff = lineDiff(before, after)
  return (
    <div className="flex flex-col gap-2">
      <p className="text-muted-foreground text-xs tabular-nums">
        <span className="text-success-foreground">+{diff.added.length}</span>{' '}
        <span className="text-destructive">−{diff.removed.length}</span> {summary}
      </p>
      {before.endsWith('\n') !== after.endsWith('\n') && (
        <p className="text-muted-foreground text-xs">
          {after.endsWith('\n') ? 'Final newline added' : 'Final newline removed'}
        </p>
      )}
      <CodeBlock
        code={diff.code}
        language={codeLanguage(path)}
        highlight={diff.code.length <= HIGHLIGHT_LIMIT}
        diff={{ added: diff.added, removed: diff.removed }}
        showLineNumbers
        label={label}
      >
        <CodeBlockContent />
      </CodeBlock>
    </div>
  )
}

export function fileDiffLabel(path: string) {
  return `Changes to ${basename(path)}`
}
