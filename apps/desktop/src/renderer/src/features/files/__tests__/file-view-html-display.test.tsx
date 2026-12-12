import { waitFor } from '@/test/render'
import { fireEvent } from '@testing-library/react'
import {
  setup,
  htmlAcquire,
  htmlState,
  htmlRelease,
  read,
  fingerprintForDisplay,
  acknowledgeDisplay,
  historyList,
} from '@/test/file-view-fixture'
import { expect, test } from 'vitest'
import { act } from '@/test/render'
import { freezeBuffers } from '@/lib/buffer-registry'

test('an HTML display is published through a ready fingerprint, not iframe load alone', async () => {
  read.mockResolvedValue('<html></html>')
  historyList.mockResolvedValue([])
  fingerprintForDisplay.mockResolvedValue({
    fingerprint: 'fingerprint-a',
    receipt: 'receipt',
    revision: 'revision-a',
  })
  htmlState.mockResolvedValue({ fingerprint: 'fingerprint-a' })
  setup('page.html')
  await waitFor(() =>
    expect(htmlAcquire).toHaveBeenCalledWith({ remote: 'syv-ai/site', path: 'page.html' }),
  )
  const iframe = document.querySelector('iframe')
  expect(iframe).toHaveAttribute('aria-label', 'page.html')
  expect(iframe).toHaveAttribute('src', 'holi-page://page')
  expect(iframe).toHaveAttribute('sandbox', 'allow-scripts allow-popups')
  fireEvent.load(iframe!)
  await waitFor(() => expect(htmlState).toHaveBeenCalled())
  await waitFor(() => expect(acknowledgeDisplay).toHaveBeenCalled())
  expect(htmlRelease).not.toHaveBeenCalled()
})

test('iframe loading without native success never acknowledges committed content', async () => {
  read.mockResolvedValue('<h1>waiting</h1>')
  historyList.mockResolvedValue([])
  htmlState.mockResolvedValue({ fingerprint: null })
  fingerprintForDisplay.mockResolvedValue({
    fingerprint: 'source',
    receipt: 'current',
    revision: 'revision-a',
  })
  setup('page.html')
  await waitFor(() => expect(document.querySelector('iframe')).not.toBeNull())
  fireEvent.load(document.querySelector('iframe')!)
  await act(async () => {})
  expect(acknowledgeDisplay).not.toHaveBeenCalled()
})

test('an older rendered HTML document cannot acknowledge newer committed bytes', async () => {
  read.mockResolvedValue('<h1>newer</h1>')
  historyList.mockResolvedValue([])
  htmlState.mockResolvedValue({ fingerprint: 'old-rendering' })
  fingerprintForDisplay.mockResolvedValue({
    fingerprint: 'new-commit',
    receipt: 'newer',
    revision: 'revision-b',
  })
  setup('page.html')
  await waitFor(() => expect(document.querySelector('iframe')).not.toBeNull())
  fireEvent.load(document.querySelector('iframe')!)
  await waitFor(() => expect(fingerprintForDisplay).toHaveBeenCalled())
  expect(acknowledgeDisplay).not.toHaveBeenCalled()
})

test('an agent lock rejects an HTML receipt already in flight', async () => {
  read.mockResolvedValue('<h1>content</h1>')
  historyList.mockResolvedValue([])
  htmlState.mockResolvedValue({ fingerprint: 'rendered' })
  let finish!: (value: { fingerprint: string; receipt: string; revision: string | null }) => void
  fingerprintForDisplay.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve
    }),
  )
  setup('page.html')
  await waitFor(() => expect(fingerprintForDisplay).toHaveBeenCalled())
  const release = freezeBuffers()
  try {
    await act(async () =>
      finish({ fingerprint: 'rendered', receipt: 'stale', revision: 'revision-a' }),
    )
    expect(acknowledgeDisplay).not.toHaveBeenCalled()
  } finally {
    release()
  }
})
