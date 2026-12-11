import { capClient, trpc } from '@/plugin-api'
import type { PdfCapabilities } from '../main/capabilities'

export const pdfCap = capClient<PdfCapabilities>('pdf')

export function readPdf(remote: string, path: string) {
  return trpc.files.read.query({ remote, path })
}

export function writePdf(remote: string, path: string, bytes: Uint8Array) {
  return trpc.files.write.mutate({ remote, path, bytes })
}

export function readNoteText(remote: string, path: string) {
  return trpc.notes.read.query({ remote, path })
}
