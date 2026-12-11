import { Provider, createStore } from 'jotai'
import { render, screen, waitFor, within } from '@/test/render'
import { activeRemoteAtom } from '../../../state/vaults'
import { installedPluginsAtom } from '../../../state/plugins'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { OnboardingRitual } from '../onboarding-ritual'

let paths: string[] = []
let inputs: { path: string; input: unknown }[] = []

beforeEach(() => {
  paths = []
  inputs = []
  // @ts-expect-error — the preload bridge is not typed onto window in tests.
  window.holi = {
    trpc: async (op: { path: string; input: unknown }) => {
      paths.push(op.path)
      inputs.push(op)
      if (op.path === 'github.orgs') return { ok: true, data: { orgs: [] } }
      if (op.path === 'github.repos') {
        return {
          ok: true,
          data: [{ remote: 'ada/team', isVault: true, canPush: true, visibility: 'private' }],
        }
      }
      return { ok: true, data: undefined }
    },
  }
})

afterEach(() => {
  // @ts-expect-error — as above.
  delete window.holi
})

const activeAct = () => {
  const el = document.querySelector('.obrit-act[data-state="active"]')
  if (el === null) throw new Error('no act is active')
  return el as HTMLElement
}

async function nameAndContinue() {
  await userEvent.type(screen.getByRole('textbox', { name: 'Vault name' }), 'scratch')
  await userEvent.click(screen.getByRole('button', { name: /continue/i }))
}

async function pastPlugins() {
  await waitFor(() => expect(activeAct()).toHaveAttribute('data-act', 'plugins'))
  await userEvent.click(screen.getByRole('button', { name: /continue/i }))
  await waitFor(() => expect(activeAct()).toHaveAttribute('data-act', 'settings'))
}

async function create() {
  await userEvent.click(screen.getByRole('button', { name: /create vault/i }))
}

const BUILT = { timeout: 5000 }

const settled = () =>
  waitFor(() => expect(screen.getByText(/your vault is ready/i)).toBeInTheDocument(), BUILT)

test('only the act on screen can be reached: the others are inert', async () => {
  render(<OnboardingRitual mode="first-run" dryRun onDismiss={vi.fn()} />)
  await userEvent.click(screen.getByRole('button', { name: /begin/i }))
  expect(document.querySelector('[data-act="greeting"]')).toHaveAttribute('inert')
  expect(activeAct()).not.toHaveAttribute('inert')
})

test('walks naming → plugins → settings → build → threshold without creating anything', async () => {
  const onDismiss = vi.fn()
  render(<OnboardingRitual mode="add-vault" dryRun onDismiss={onDismiss} />)

  await nameAndContinue()
  await pastPlugins()

  const settings = activeAct()
  expect(within(settings).getByRole('group', { name: 'Keep a daily note' })).toBeInTheDocument()

  await userEvent.click(within(settings).getByRole('radio', { name: 'Dark' }))
  await create()

  await waitFor(() => expect(activeAct()).toHaveAttribute('data-act', 'threshold'))
  expect(within(activeAct()).getByText(/building your vault/i)).toBeInTheDocument()
  const threshold = within(activeAct())
  const openVault = await threshold.findByRole('button', { name: /open vault/i }, BUILT)
  expect(threshold.getByText('Search').parentElement).toHaveTextContent('⌘K')
  expect(threshold.getByText('New document').parentElement).toHaveTextContent('⌘N')
  expect(threshold.getByText('Agent sessions').parentElement).toHaveTextContent('⌘J')
  await userEvent.click(openVault)
  expect(onDismiss).toHaveBeenCalled()

  expect(paths).not.toContain('vaults.create')
  expect(paths).not.toContain('vaults.add')
  expect(paths).not.toContain('settings.write')
  expect(paths).not.toContain('vaults.list')
})

test('a real run creates nothing until the last question is answered', async () => {
  render(<OnboardingRitual mode="add-vault" onDismiss={vi.fn()} />)
  await nameAndContinue()
  await pastPlugins()
  expect(paths).not.toContain('vaults.create')

  await create()
  await waitFor(() => expect(paths).toContain('vaults.create'))
  await settled()
})

test('creating does not activate the vault before its answers are written', async () => {
  const store = createStore()
  render(
    <Provider store={store}>
      <OnboardingRitual mode="add-vault" onDismiss={vi.fn()} />
    </Provider>,
  )
  await nameAndContinue()
  await pastPlugins()
  await create()
  await waitFor(() => expect(paths).toContain('vaults.create'))

  expect(store.get(activeRemoteAtom)).toBeNull()
  await settled()
})

test('a plugin turned off is written into the new vault’s settings', async () => {
  const store = createStore()
  store.set(installedPluginsAtom, [{ info: { id: 'pdf', label: 'PDF', default: true } }] as never)
  render(
    <Provider store={store}>
      <OnboardingRitual mode="add-vault" onDismiss={vi.fn()} />
    </Provider>,
  )
  await nameAndContinue()
  await waitFor(() => expect(activeAct()).toHaveAttribute('data-act', 'plugins'))
  await userEvent.click(within(activeAct()).getByRole('checkbox', { name: 'PDF' }))
  await userEvent.click(screen.getByRole('button', { name: /continue/i }))
  await waitFor(() => expect(activeAct()).toHaveAttribute('data-act', 'settings'))
  await create()

  await waitFor(() => expect(paths).toContain('settings.write'), BUILT)
  const write = inputs.find((op) => op.path === 'settings.write')!.input as {
    committedJson: string
  }
  expect(JSON.parse(write.committedJson).plugins).toEqual({ pdf: false })
})

test('joining in a dry run clones nothing', async () => {
  const onDismiss = vi.fn()
  render(<OnboardingRitual mode="add-vault" dryRun onDismiss={onDismiss} />)
  await userEvent.click(screen.getByRole('button', { name: /join vaults in your accounts/i }))
  await userEvent.click(await screen.findByRole('button', { name: /ada\/team/ }))
  await waitFor(() => expect(onDismiss).toHaveBeenCalled())
  expect(paths).not.toContain('vaults.add')
})
