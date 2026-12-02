import { act, cleanup, screen } from '@testing-library/react'
import { render } from '@/test/render'
import { toast } from 'sonner'
import { afterEach, expect, test } from 'vitest'
import { Toaster } from '../sonner'

function ToastHarness() {
  return <Toaster />
}

afterEach(() => {
  cleanup()
  toast.dismiss()
})

test('status icons in success and warning toasts use theme foreground colors', async () => {
  render(<ToastHarness />)
  act(() => {
    toast.success('Copied')
    toast.warning('Check this')
  })

  const success = await screen.findByText('Copied')
  const warning = await screen.findByText('Check this')
  expect(success.closest('[data-sonner-toast]')?.querySelector('svg')).toHaveClass(
    'text-success-foreground',
  )
  expect(warning.closest('[data-sonner-toast]')?.querySelector('svg')).toHaveClass(
    'text-warning-foreground',
  )
})
