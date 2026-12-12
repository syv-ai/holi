import { act, cleanup, render, screen } from '@testing-library/react'
import { atom } from 'jotai'
import { afterEach, describe, expect, it, vi } from 'vitest'

const deps = vi.hoisted(() => ({
  renderAsync: vi.fn(),
  open: vi.fn(),
}))

vi.mock('docx-preview', () => ({ renderAsync: deps.renderAsync }))
vi.mock('@syv-ai/pptx-renderer', () => ({
  PptxViewer: { open: deps.open },
  RECOMMENDED_ZIP_LIMITS: {},
}))
vi.mock('../renderer/archive-size', () => ({ checkOfficeArchive: vi.fn() }))
vi.mock('@/plugin-api', () => ({ openExternal: vi.fn(), activeModeAtom: atom('light') }))
const { DocxView } = await import('../renderer/docx-view')
const { PptxView } = await import('../renderer/pptx-view')

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

const props = {
  bytes: new Uint8Array([1]) as Uint8Array<ArrayBuffer>,
  name: 'document',
  path: 'document',
  generation: 11,
  presented: vi.fn(),
  failed: vi.fn(),
  retry: vi.fn(),
}

describe('reader presentation', () => {
  it('waits for a DOCX page image to decode before acknowledging it', async () => {
    let resolve!: () => void
    const decoded = new Promise<void>((done) => (resolve = done))
    deps.renderAsync.mockImplementation(async (_bytes, pages: HTMLElement) => {
      const page = pages.ownerDocument.createElement('section')
      page.className = 'docx'
      const image = pages.ownerDocument.createElement('img')
      image.decode = () => decoded
      Object.defineProperty(image, 'naturalWidth', { value: 1 })
      Object.defineProperty(image, 'naturalHeight', { value: 1 })
      page.appendChild(image)
      pages.appendChild(page)
    })
    render(<DocxView {...props} />)
    await act(async () => Promise.resolve())
    expect(props.presented).not.toHaveBeenCalled()
    await act(async () => resolve())
    expect(props.presented).toHaveBeenCalledWith(11)
  })

  it('shows Retry and reports a DOCX image that fails to decode', async () => {
    deps.renderAsync.mockImplementation(async (_bytes, pages: HTMLElement) => {
      const page = pages.ownerDocument.createElement('section')
      page.className = 'docx'
      const image = pages.ownerDocument.createElement('img')
      image.decode = () => Promise.reject(new Error('image decode failed'))
      page.appendChild(image)
      pages.appendChild(page)
    })
    render(<DocxView {...props} />)
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(props.failed).toHaveBeenCalledWith(11, 'image decode failed')
  })

  it('acknowledges a PPTX whose first slide callback precedes insertion', async () => {
    deps.open.mockImplementation(async (_bytes, slides: HTMLElement, options) => {
      const slide = slides.ownerDocument.createElement('div')
      options.onSlideRendered(0, slide)
      slides.appendChild(slide)
      return { destroy: vi.fn() }
    })
    render(<PptxView {...props} />)
    expect(await screen.findByLabelText('document')).toBeTruthy()
    await act(async () => Promise.resolve())
    expect(props.presented).toHaveBeenCalledWith(11)
  })

  it('rejects a PPTX whose callback element was never inserted', async () => {
    deps.open.mockImplementation(async (_bytes, slides: HTMLElement, options) => {
      options.onSlideRendered(0, slides.ownerDocument.createElement('div'))
      return { destroy: vi.fn() }
    })
    render(<PptxView {...props} />)
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(props.failed).toHaveBeenCalledWith(11, 'No slides were rendered.')
    expect(props.presented).not.toHaveBeenCalled()
  })
})
