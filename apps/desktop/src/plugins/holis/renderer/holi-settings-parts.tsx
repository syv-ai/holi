import { useSetAtom } from 'jotai'
import { openDocumentAtom, type KeptEdit } from '@/plugin-api'
import type { HoliFileIssue } from './holis-cap'
import { Button } from '@/components/ui/button'
import { Frame, FramePanel } from '@/components/ui/frame'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'

export function Group({
  title,
  blurb,
  children,
}: {
  title: string
  blurb?: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <section aria-label={title} className="flex flex-col gap-2">
      <div className="flex flex-col gap-0.5 px-1">
        <h4 className="type-eyebrow">{title}</h4>
        {blurb !== undefined && <p className="type-caption">{blurb}</p>}
      </div>
      <Frame stacked spacing="sm">
        {children}
      </Frame>
    </section>
  )
}

export function Row({
  label,
  hint,
  control,
  children,
}: {
  label: string
  hint?: string
  control?: React.ReactNode
  children?: React.ReactNode
}): React.JSX.Element {
  return (
    <FramePanel>
      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-4">
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="text-sm font-medium">{label}</span>
            {hint !== undefined && <span className="type-caption">{hint}</span>}
          </div>
          {control}
        </div>
        {children}
      </div>
    </FramePanel>
  )
}

const linesOf = (text: string): string[] =>
  text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '')

export function LinesField({
  label,
  text,
  placeholder,
  onSave,
  onUndone,
}: {
  label: string
  text: KeptEdit<string>
  placeholder: string
  onSave: (lines: string[]) => void
  onUndone: () => void
}): React.JSX.Element {
  return (
    <Textarea
      aria-label={label}
      className="min-h-20 font-mono text-xs"
      placeholder={placeholder}
      value={text.value}
      onChange={(e) => text.set(e.target.value)}
      onBlur={() => {
        const lines = linesOf(text.value)
        text.set(lines.join('\n'))
        if (lines.join('\n') === text.stored) onUndone()
        else onSave(lines)
      }}
    />
  )
}

export function Loading(): React.JSX.Element {
  return (
    <div role="status" aria-label="Loading" className="flex flex-col gap-2">
      <Skeleton className="h-6 w-40" />
      <Skeleton className="h-40" />
    </div>
  )
}

export function FileIssue({ issue, retry }: { issue: HoliFileIssue; retry: () => void }) {
  const open = useSetAtom(openDocumentAtom)
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 type-label">
      <span className="min-w-0 flex-1">
        {issue.message} {issue.next}
      </span>
      <Button size="xs" variant="secondary" onClick={() => open(issue.path)}>
        Open file
      </Button>
      <Button size="xs" variant="secondary" onClick={retry}>
        Check again
      </Button>
    </div>
  )
}

export function ReadError({ retry }: { retry: () => void }): React.JSX.Element {
  return (
    <div role="alert" className="flex items-center gap-2 type-label">
      Could not read its files.
      <Button size="xs" variant="secondary" onClick={retry}>
        Retry
      </Button>
    </div>
  )
}
