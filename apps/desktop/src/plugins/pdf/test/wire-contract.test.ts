import { expectTypeOf, test } from 'vitest'
import type { RenderedPdf } from '@holi/shared'
import type { PdfCapabilities } from '../main/capabilities'

test('pdf.render answers what Export minutes reads', () => {
  type Rendered = Awaited<ReturnType<PdfCapabilities['pdf.render']['run']>>
  expectTypeOf<Rendered>().toExtend<RenderedPdf>()
})
