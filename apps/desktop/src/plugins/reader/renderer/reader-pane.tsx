import type { ReactNode } from 'react'
import { fileRefreshToken } from '@holi/shared'
import { useAtomValue } from 'jotai'
import { ErrorState } from '@/composites/empty-state'
import { activeRemoteAtom, snapshotAtom, useBinaryFileDisplay } from '@/plugin-api'

export function ReaderPane({
  path,
  children,
  visible,
  focused,
}: {
  path: string
  visible: boolean
  focused: boolean
  children: (
    source: { bytes: Uint8Array<ArrayBuffer>; generation: number },
    display: ReturnType<typeof useBinaryFileDisplay>,
  ) => ReactNode
}) {
  const remote = useAtomValue(activeRemoteAtom)
  const fileMeta = useAtomValue(snapshotAtom).files.find((file) => file.path === path)
  const display = useBinaryFileDisplay({
    remote,
    path,
    visible,
    focused,
    version: fileRefreshToken(fileMeta) ?? null,
  })
  const file = display
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background" data-reader={path}>
      {file.error !== null ? (
        <ErrorState title="This file didn’t open" message={file.error} onRetry={file.retry} />
      ) : file.source === null ? (
        <ReaderLoading />
      ) : (
        <div key={file.source.generation} className="flex min-h-0 flex-1 flex-col">
          {children(file.source, file)}
        </div>
      )}
    </div>
  )
}

export function ReaderLoading() {
  return (
    <div role="status" aria-label="Loading file" className="flex min-h-0 flex-1 justify-center p-6">
      <span className="block aspect-3/4 w-full max-w-xl rounded-md motion-shimmer" />
    </div>
  )
}
