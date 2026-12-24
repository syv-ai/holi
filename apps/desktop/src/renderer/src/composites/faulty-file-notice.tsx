import type { ReactNode } from 'react'
import { TriangleAlert } from 'lucide-react'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'

const firstLine = (reason: string): string => reason.split('\n', 1)[0]!.replace(/:$/, '')

export function FaultyFileNotice({
  title,
  path,
  reason,
  onOpen,
  children,
}: {
  title: string
  path: string
  reason: string
  onOpen: () => void
  children?: ReactNode
}): React.JSX.Element {
  return (
    <Alert variant="warning">
      <TriangleAlert aria-hidden />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        <span className="font-mono text-xs break-all">{path}</span>
        <p className="break-words">It does not read: {firstLine(reason)}</p>
        <p>
          Holi leaves the file as it is. Correct it as text to see and change its settings here.
        </p>
      </AlertDescription>
      <AlertAction placement="below">
        <Button size="sm" variant="secondary" onClick={onOpen}>
          Open file
        </Button>
        {children}
      </AlertAction>
    </Alert>
  )
}
