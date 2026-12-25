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

test('closed with its button, the same error can be shown again', async () => {
  render(<Toaster />)
  toast.error('Not saved')
  await settle()
  await user().click(screen.getByRole('button', { name: 'Close toast' }))
  toast.error('Not saved')
  await settle()
  await settle()
  expect(shown()).toBe(1)
})

test('an error is closed by the id it was raised with', async () => {
  render(<Toaster />)
  toast.error('Not saved', { id: 'save' })
  toast.error('Not sent', { id: 'send' })
  await settle()
  toast.dismiss('save')
  await settle()
  await settle()
  expect(screen.queryByText('Not saved')).toBeNull()
  expect(screen.getByText('Not sent')).toBeInTheDocument()
})

test('an error raised again behind others comes to the front', async () => {
  render(<Toaster />)
  const closed = vi.fn()
  for (const name of ['One', 'Two', 'Three', 'Four'])
    toast.error(name, { id: name, onDismiss: closed })
  await settle()
  toast.error('One', { id: 'One', onDismiss: closed })
  await settle()
  await settle()
  expect(shown()).toBe(4)
  expect(document.querySelector('[data-sonner-toast][data-front=true]')).toHaveTextContent('One')
  expect(closed).not.toHaveBeenCalled()
})

test('two errors with the same words and an action each keep their own', async () => {
  render(<Toaster />)
  const first = vi.fn()
  const second = vi.fn()
  toast.error('Not loaded', { action: { label: 'Retry', onClick: first } })
  toast.error('Not loaded', { action: { label: 'Retry', onClick: second } })
  await settle()
  for (const button of screen.getAllByRole('button', { name: 'Retry' })) await user().click(button)
  expect(first).toHaveBeenCalledOnce()
  expect(second).toHaveBeenCalledOnce()
})

test('an error hidden behind three others takes no clicks', async () => {
  render(<Toaster />)
  for (const name of ['One', 'Two', 'Three', 'Four']) toast.error(name)
  await settle()
  const pointer = (visible: boolean) =>
    [...document.querySelectorAll(`[data-sonner-toast][data-visible=${visible}]`)].map(
      (element) => getComputedStyle(element).pointerEvents,
    )
  expect(pointer(false)).toEqual(['none'])
  expect(pointer(true)).toEqual(['auto', 'auto', 'auto'])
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
