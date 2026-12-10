import type { Book, View } from './vendor/foliate/view.js'
import { withInertPolicy } from './inert-frame'

type ChapterType = 'application/xhtml+xml' | 'text/html'

function essence(type: string): string {
  return type.split(';')[0]!.trim().toLowerCase()
}

/** @public */
export function chapterType(type: string): ChapterType | null {
  const plain = essence(type)
  if (plain === 'text/html') return 'text/html'
  if (['application/xhtml+xml', 'application/xml', 'text/xml'].includes(plain))
    return 'application/xhtml+xml'
  return null
}

/** @public */
export function imagePage(src: string): string {
  const escaped = src.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
  return withInertPolicy(
    `<html xmlns="http://www.w3.org/1999/xhtml"><head><title></title></head><body style="margin:0"><img src="${escaped}" alt="" style="display:block;max-width:100%;max-height:100vh;margin:auto"/></body></html>`,
    'application/xhtml+xml',
  )
}

export function closeBook(view: View | null, book: Book | null): void {
  try {
    view?.close()
  } catch (err) {
    console.warn('[reader] closing the book failed:', err)
  }
  view?.remove()
  book?.destroy()
}

export function guardChapters(book: Book): void {
  for (const item of book.resources.manifest) item.mediaType = essence(item.mediaType)
  const kept = book.resources.spine.filter(
    ({ idref }) => book.resources.getItemByID(idref) !== undefined,
  )
  kept.forEach(({ idref }, index) => {
    const item = book.resources.getItemByID(idref)
    const section = book.sections[index]
    if (item === undefined || section == null) return
    const type = chapterType(item.mediaType)
    if (type !== null) {
      item.mediaType = type
      return
    }
    const load = section.load.bind(section)
    const unload = section.unload.bind(section)
    let page: string | null = null
    section.load = async () => {
      const inner = await load()
      if (inner == null) return inner
      page = URL.createObjectURL(new Blob([imagePage(inner)], { type: 'application/xhtml+xml' }))
      return page
    }
    section.unload = () => {
      if (page !== null) URL.revokeObjectURL(page)
      page = null
      unload()
    }
  })
}
