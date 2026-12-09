import { AccessibilityState } from '@nativescript/core'
import { ActionBar, defineComponent, h, onUnmounted, ref } from 'nativescript-vue'
import { createMobileShell, type ShellDependencies, type ShellState } from './shell-model'
import { createNotesBrowserView } from './notes-browser-view'

export function createShellView(dependencies: ShellDependencies) {
  return defineComponent({
    name: 'HoliMobileShell',
    setup() {
      const state = ref<ShellState>({
        credentialAvailable: false,
        auth: 'idle',
        vault: null,
        vaultLoading: true,
        screen: 'vaults',
        remembered: [],
        repositories: [],
        branches: [],
        discoveryLoading: false,
        acquisitionLoading: false,
        acquisitionCancelling: false,
      })
      const model = createMobileShell(dependencies, (next) => {
        state.value = next
      })
      const notes = ref<{ remote: string; branch: string } | null>(null)
      void model.restore()
      onUnmounted(() => model.dispose())
      const button = (text: string, id: string, action: () => void, enabled = true) =>
        h('Button', {
          key: id,
          text,
          automationText: id,
          onTap: action,
          isEnabled: enabled,
          accessible: true,
          accessibilityState: enabled ? undefined : AccessibilityState.Disabled,
          marginTop: 12,
        })
      const label = (text: string, id: string) =>
        h('Label', { key: id, text, automationText: id, textWrap: true, marginTop: 8 })
      const NotesView = createNotesBrowserView()
      return () =>
        h('Frame', { automationText: 'shell-root' }, [
          notes.value
            ? h(NotesView, { browser: dependencies.notesFor(notes.value) })
            : h('Page', null, [
                h(ActionBar, { title: 'Holi' }),
                h('ScrollView', { automationText: 'shell-scroll' }, [
                  h('StackLayout', { padding: 24 }, [
                    label(
                      state.value.credentialAvailable
                        ? 'GitHub credential available'
                        : 'Not signed in to GitHub',
                      'github-status',
                    ),
                    state.value.auth !== 'idle'
                      ? h('StackLayout', { orientation: 'horizontal', marginTop: 12 }, [
                          h('ActivityIndicator', { busy: true }),
                          label(
                            state.value.auth === 'starting'
                              ? 'Starting GitHub sign-in…'
                              : 'Waiting for GitHub authorization…',
                            'github-auth-status',
                          ),
                        ])
                      : null,
                    state.value.auth === 'waiting' && state.value.code
                      ? label(`Enter ${state.value.code} at github.com/login/device`, 'github-code')
                      : null,
                    state.value.authError ? label(state.value.authError, 'github-error') : null,
                    state.value.credentialError
                      ? label(state.value.credentialError, 'github-credential-error')
                      : null,
                    state.value.auth === 'idle' && !state.value.credentialAvailable
                      ? button(
                          state.value.authError ? 'Retry GitHub sign-in' : 'Sign in with GitHub',
                          state.value.authError ? 'github-retry' : 'github-sign-in',
                          () => void model.signIn(),
                        )
                      : null,
                    state.value.verificationUri
                      ? button(
                          'Open GitHub verification',
                          'github-open-browser',
                          () => void model.openVerification(),
                        )
                      : null,
                    state.value.auth !== 'idle'
                      ? button('Cancel', 'github-cancel', model.cancel)
                      : null,
                    state.value.credentialAvailable
                      ? button('Sign out', 'github-sign-out', () => void model.signOut())
                      : null,
                    label(
                      state.value.vaultLoading
                        ? 'Checking saved vault…'
                        : state.value.vault
                          ? `Vault: ${state.value.vault.remote} (${state.value.vault.branch})`
                          : 'No saved vault is available offline.',
                      'vault-status',
                    ),
                    state.value.vaultError ? label(state.value.vaultError, 'vault-error') : null,
                    state.value.vaultError
                      ? button('Retry vault', 'vault-retry', () => void model.restore())
                      : null,
                    state.value.vault
                      ? button('Open saved vault', 'vault-open', async () => {
                          const opened = await model.openVault(state.value.vault!)
                          if (opened) notes.value = opened
                        })
                      : null,
                    ...state.value.remembered
                      .filter((selection) => selection.remote !== state.value.vault?.remote)
                      .map((selection) =>
                        button(
                          `Open ${selection.remote} (${selection.branch}) offline`,
                          `vault-open-${selection.remote.replace('/', '-')}`,
                          async () => {
                            const opened = await model.openVault(selection)
                            if (opened) notes.value = opened
                          },
                        ),
                      ),
                    state.value.screen === 'vaults'
                      ? button('Add vault', 'vault-add', () => void model.showRepositories())
                      : null,
                    state.value.screen !== 'vaults'
                      ? button('Close picker', 'vault-picker-close', model.closePicker)
                      : null,
                    state.value.screen === 'repositories'
                      ? h('StackLayout', { key: 'repository-picker' }, [
                          label('GitHub repositories', 'repository-heading'),
                          state.value.discoveryLoading
                            ? h('ActivityIndicator', {
                                busy: true,
                                automationText: 'repository-loading',
                              })
                            : null,
                          state.value.discoveryError
                            ? label(state.value.discoveryError, 'repository-error')
                            : null,
                          !state.value.discoveryLoading
                            ? button(
                                'Refresh repositories',
                                'repository-refresh',
                                () => void model.showRepositories(),
                              )
                            : null,
                          ...state.value.repositories.map((repo) =>
                            button(
                              `${repo.remote} · ${repo.private ? 'Private' : 'Public'}${repo.canPush ? '' : ' · Read only'}`,
                              `repository-${repo.remote.replace('/', '-')}`,
                              () => void model.chooseRepository(repo.remote),
                              repo.canPush,
                            ),
                          ),
                          !state.value.discoveryLoading &&
                          !state.value.discoveryError &&
                          state.value.repositories.length === 0
                            ? label(
                                'No repositories found. Refresh to try again.',
                                'repository-empty',
                              )
                            : null,
                        ])
                      : null,
                    state.value.screen === 'branches'
                      ? h('StackLayout', { key: 'branch-picker' }, [
                          button('Back to repositories', 'branch-back', model.backToRepositories),
                          label(
                            `Branches for ${state.value.repository?.remote ?? ''}`,
                            'branch-heading',
                          ),
                          state.value.discoveryLoading
                            ? h('ActivityIndicator', {
                                busy: true,
                                automationText: 'branch-loading',
                              })
                            : null,
                          state.value.discoveryError
                            ? label(state.value.discoveryError, 'branch-error')
                            : null,
                          !state.value.discoveryLoading && !state.value.acquisitionLoading
                            ? button(
                                'Refresh branches',
                                'branch-refresh',
                                () =>
                                  state.value.repository &&
                                  void model.chooseRepository(state.value.repository.remote),
                              )
                            : null,
                          ...state.value.branches.map((branch) =>
                            button(
                              `${branch}${state.value.branch === branch ? ' ✓' : ''}`,
                              `branch-${branch}`,
                              () => model.chooseBranch(branch),
                            ),
                          ),
                          !state.value.discoveryLoading &&
                          !state.value.discoveryError &&
                          state.value.branches.length === 0
                            ? label('No branches found. Refresh to try again.', 'branch-empty')
                            : null,
                          state.value.acquisitionError
                            ? label(state.value.acquisitionError, 'acquisition-error')
                            : null,
                          state.value.acquisitionLoading
                            ? button(
                                state.value.acquisitionCancelling
                                  ? 'Cancelling acquisition…'
                                  : 'Cancel acquisition',
                                'acquisition-cancel',
                                model.cancelAcquisition,
                              )
                            : button(
                                'Acquire vault',
                                'acquisition-start',
                                () => void model.acquireVault(),
                                Boolean(state.value.branch) && !state.value.discoveryLoading,
                              ),
                          state.value.acquisitionLoading
                            ? h('ActivityIndicator', {
                                busy: true,
                                automationText: 'acquisition-loading',
                              })
                            : null,
                        ])
                      : null,
                  ]),
                ]),
              ]),
        ])
    },
  })
}
