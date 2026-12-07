import {
  mdxAcquire,
  mdxCompileModules,
  mdxPresentExecution,
  mdxStatus,
  read,
  setup,
  typeInto,
} from '@/test/file-view-fixture'
import { expect, test } from 'vitest'
import userEvent from '@testing-library/user-event'
import { screen, waitFor } from '@/test/render'

test('an unapproved MDX file opens as editable source without compiling a guest', async () => {
  read.mockResolvedValue('# Draft\n')
  mdxStatus.mockResolvedValue({ trusted: false, context: null, approved: [] })
  setup('notes/page.mdx')

  await waitFor(() => expect(document.querySelector('.cm-content')).toHaveTextContent('# Draft'))
  expect(screen.getByRole('tab', { name: 'Source' })).toHaveAttribute('aria-selected', 'true')
  expect(mdxCompileModules).not.toHaveBeenCalled()
  expect(mdxPresentExecution).not.toHaveBeenCalled()
  expect(mdxAcquire).not.toHaveBeenCalled()

  await typeInto('# Edited draft\n')
  expect(document.querySelector('.cm-content')).toHaveTextContent('# Edited draft')
  expect(mdxCompileModules).not.toHaveBeenCalled()
})
