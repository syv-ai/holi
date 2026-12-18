import type { RenderedPdf } from '@holi/shared'
import { capClient, type UiCapability } from '@/plugin-api'

export const pdfCap = capClient<{
  'pdf.render': UiCapability<{ path: string; template: string; out: string }, RenderedPdf>
}>('pdf')
