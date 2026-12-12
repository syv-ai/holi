import { lazy, Suspense } from 'react'
import { readableDoc } from '@holi/shared'
import { ReaderLoading, ReaderPane } from './reader-pane'

const DocxView = lazy(() => import('./docx-view').then((m) => ({ default: m.DocxView })))
const PptxView = lazy(() => import('./pptx-view').then((m) => ({ default: m.PptxView })))
const EpubView = lazy(() => import('./epub-view').then((m) => ({ default: m.EpubView })))

const VIEWS = { docx: DocxView, pptx: PptxView, epub: EpubView } as const

export function ReaderView({
  path,
  visible = true,
  focused = visible,
}: {
  path: string
  visible?: boolean
  focused?: boolean
}) {
  const format = readableDoc(path)
  if (format === null) return null
  const View = VIEWS[format]
  const name = path.slice(path.lastIndexOf('/') + 1)
  return (
    <ReaderPane path={path} visible={visible} focused={focused}>
      {(source, display) => (
        <Suspense fallback={<ReaderLoading />}>
          <View
            bytes={new Uint8Array(source.bytes)}
            generation={source.generation}
            presented={display.presented}
            failed={display.failed}
            retry={display.retry}
            name={name}
            path={path}
          />
        </Suspense>
      )}
    </ReaderPane>
  )
}
