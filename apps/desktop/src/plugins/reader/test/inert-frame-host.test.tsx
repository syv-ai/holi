import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { atom } from 'jotai'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/plugin-api', () => ({ openExternal: vi.fn(), activeModeAtom: atom('light') }))
const { InertFrame } = await import('../renderer/inert-frame-host')

function pending() {
  let settle!: { resolve: () => void; reject: (err: Error) => void }
  const draw = vi.fn(() => new Promise<void>((resolve, reject) => (settle = { resolve, reject })))
  return { draw, settle: () => settle }
}

afterEach(cleanup)

describe('a file drawn in a frame', () => {
  it('acknowledges presentation only after drawing succeeds', async () => {
    const { draw, settle } = pending()
    const presented = vi.fn()
    render(
      <InertFrame
        label="a.docx"
        failure="This document didn’t open"
        draw={draw}
        generation={4}
        presented={presented}
        failed={vi.fn()}
        retry={vi.fn()}
      />,
    )
    expect(screen.getByRole('status')).toBeTruthy()
    expect(presented).not.toHaveBeenCalled()
    await act(async () => settle().resolve())
    expect(screen.queryByRole('status')).toBeNull()
    expect(presented).toHaveBeenCalledWith(4)
  })

  it('reports failed presentation and delegates Retry to a fresh source request', async () => {
    const { draw, settle } = pending()
    const failed = vi.fn()
    const retry = vi.fn()
    render(
      <InertFrame
        label="a.docx"
        failure="This document didn’t open"
        draw={draw}
        generation={5}
        presented={vi.fn()}
        failed={failed}
        retry={retry}
      />,
    )
    await act(async () => settle().reject(new Error('The document did not render.')))
    expect(screen.getByRole('alert').textContent).toContain('The document did not render.')
    expect(failed).toHaveBeenCalledWith(5, 'The document did not render.')
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(retry).toHaveBeenCalledOnce()
    expect(draw).toHaveBeenCalledOnce()
  })

  it('does not acknowledge a draw that completes after its source is retired', async () => {
    const { draw, settle } = pending()
    const presented = vi.fn()
    const { unmount } = render(
      <InertFrame
        label="a.docx"
        failure="x"
        draw={draw}
        generation={8}
        presented={presented}
        failed={vi.fn()}
        retry={vi.fn()}
      />,
    )
    const signal = (draw.mock.calls[0] as unknown as [HTMLElement, AbortSignal])[1]
    unmount()
    expect(signal.aborted).toBe(true)
    await act(async () => settle().resolve())
    expect(presented).not.toHaveBeenCalled()
  })
})
