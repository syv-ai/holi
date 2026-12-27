import { createStore, Provider } from 'jotai'
import { expect, test } from 'vitest'
import { act, render, screen } from '@/test/render'
import { confirmShareAtom } from '@/state/share-confirm'
import { activeRemoteAtom } from '@/state/vaults'
import { ShareConfirm } from '../share-confirm'

const REMOTE = 'syv-ai/notes'

function mount() {
  const store = createStore()
  store.set(activeRemoteAtom, REMOTE)
  const view = render(
    <Provider store={store}>
      <ShareConfirm />
    </Provider>,
  )
  const ask = (names: string[], folders: string[] = []) => {
    let asked!: Promise<boolean>
    act(() => {
      asked = store.set(confirmShareAtom, {
        remote: REMOTE,
        moves: names.map((name) => ({ from: `${name}.local.md`, to: `${name}.md` })),
        folders: folders.map((name) => ({ from: `${name}.local.d`, to: `${name}.d` })),
      })
    })
    return asked
  }
  return { store, view, ask }
}

test.each([
  ['moves', 'drafts.local.d/Plan.md', 'Team/Plan.md'],
  ['folders', 'drafts.local.d', 'Team/Published'],
])('shows the destination before confirming %s', async (kind, from, to) => {
  const { store } = mount()
  act(() => {
    void store.set(confirmShareAtom, { remote: REMOTE, moves: [], [kind]: [{ from, to }] })
  })
  expect(await screen.findByRole('alertdialog')).toHaveTextContent(to)
})

test('names the files a move would share, up to a few', async () => {
  const { ask } = mount()
  void ask(['a', 'b', 'c', 'd', 'e', 'f', 'g'])

  const dialog = await screen.findByRole('alertdialog', { name: 'Share 7 items with the vault?' })
  expect(dialog).toHaveTextContent('a.local.md')
  expect(dialog).toHaveTextContent('e.local.md')
  expect(dialog).not.toHaveTextContent('f.local.md')
  expect(dialog).toHaveTextContent('and 2 more files')
})

test('discloses file moves and the full scope of sharing folders together', async () => {
  const { ask } = mount()
  void ask(['visible'], ['private'])

  const dialog = await screen.findByRole('alertdialog')
  expect(dialog).toHaveTextContent('visible.local.md')
  expect(dialog).toHaveTextContent('private.local.d')
  expect(dialog).toHaveTextContent('2 items with the vault')
  expect(dialog).toHaveTextContent('Folder and contents: private.local.d')
  expect(dialog).toHaveTextContent('including files not listed individually')
})

test('a switch to another vault declines the ask instead of showing it there', async () => {
  const { store, ask } = mount()
  const asked = ask(['plan'])
  await screen.findByRole('alertdialog')

  act(() => store.set(activeRemoteAtom, 'other/vault'))

  expect(await asked).toBe(false)
  expect(screen.queryByRole('alertdialog')).toBeNull()
})

test('an ask left open when the shell goes away is declined', async () => {
  const { view, ask } = mount()
  const asked = ask(['plan'])
  await screen.findByRole('alertdialog')

  view.unmount()

  expect(await asked).toBe(false)
})
