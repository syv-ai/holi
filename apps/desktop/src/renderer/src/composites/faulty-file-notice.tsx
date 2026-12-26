import type { ReactNode } from 'react'
import type { UnreadFile } from '@holi/shared'
import { TriangleAlert } from 'lucide-react'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'

const firstLine = (reason: string): string => reason.split('\n', 1)[0]!.replace(/:$/, '')

export function FaultyFileNotice({
  title,
  file,
  reason,
  onOpen,
  children,
}: {
  title: string
  file: UnreadFile
  reason: string
  onOpen: () => void
  children?: ReactNode
}): React.JSX.Element {
  return (
    <Alert variant="warning">
      <TriangleAlert aria-hidden />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        <span className="font-mono text-xs break-all">{file.path}</span>
        <p className="break-words">It does not read: {firstLine(reason)}</p>
        <p>
          Holi leaves the file as it is.{' '}
          {file.fix === 'text'
            ? 'Correct it as text to see and change its settings here.'
            : 'Its text is not at fault: rename or replace the file to see and change its settings here.'}
        </p>
      </AlertDescription>
      <AlertAction placement="below">
        {file.fix === 'text' && (
          <Button size="sm" variant="secondary" onClick={onOpen}>
            Open file
          </Button>
        )}
        {children}
      </AlertAction>
    </Alert>
  )
}
