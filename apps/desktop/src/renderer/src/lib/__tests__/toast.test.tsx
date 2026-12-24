import { act, cleanup, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Toaster } from '@/components/ui/sonner'
import { render } from '@/test/render'
import { toast } from '../toast'

const settle = (ms = 500) => act(() => vi.advanceTimersByTimeAsync(ms))
const user = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
const shown = () => document.querySelectorAll('[data-sonner-toast]').length

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
})

afterEach(async () => {
  toast.dismiss()
  await settle()
  cleanup()
  vi.useRealTimers()
})

test('an error and a warning stay until closed, a success closes by itself', async () => {
  render(<Toaster />)
  toast.error('Not saved')
  toast.warning('Not sent')
  toast.success('Copied')
  await settle()
  expect(shown()).toBe(3)

  await settle(60_000)
  expect(screen.queryByText('Copied')).toBeNull()
  expect(screen.getByText('Not saved')).toBeInTheDocument()

  for (const button of screen.getAllByRole('button', { name: 'Close toast' }))
    await user().click(button)
  await settle()
  expect(shown()).toBe(0)
})

test('the same error is shown once, and again after it was closed', async () => {
  render(<Toaster />)
  for (let i = 0; i < 5; i++) toast.error('Not saved', { description: 'The disk is full.' })
  toast.error('Not saved', { description: 'The file is locked.' })
  await settle()
  expect(shown()).toBe(2)

  toast.dismiss()
  toast.error('Not saved', { description: 'The disk is full.' })
  await settle()
  await settle()
  expect(shown()).toBe(1)
})

test('an error raised again by its own Retry is shown again', async () => {
  render(<Toaster />)
  const load = () => {
    toast.error('Not loaded', { action: { label: 'Retry', onClick: load } })
  }
  load()
  await settle()
  await user().click(screen.getByRole('button', { name: 'Retry' }))
  await settle()
  expect(shown()).toBe(1)
})

test('closing a toast over a dialog leaves the dialog open', async () => {
  render(
    <>
      <Dialog defaultOpen>
        <DialogContent aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>New event</DialogTitle>
          </DialogHeader>
          <DialogBody>Body</DialogBody>
        </DialogContent>
      </Dialog>
      <Toaster />
    </>,
  )
  toast.error('Not saved')
  await settle()
  await user().click(screen.getByRole('button', { name: 'Close toast' }))
  await settle()
  expect(shown()).toBe(0)
  expect(screen.getByRole('dialog')).toBeInTheDocument()
})
