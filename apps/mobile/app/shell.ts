import { ActionBar, defineComponent, h, onUnmounted, ref } from 'nativescript-vue'
import { createMobileShell, type ShellDependencies, type ShellState } from './shell-model'

export function createShellView(dependencies: ShellDependencies) {
  return defineComponent({
    name: 'HoliMobileShell',
    setup() {
      const state = ref<ShellState>({
        credentialAvailable: false,
        auth: 'idle',
        vault: null,
        vaultLoading: true,
      })
      const model = createMobileShell(dependencies, (next) => {
        state.value = next
      })
      void model.restore()
      onUnmounted(() => model.dispose())
      const button = (text: string, id: string, action: () => void) =>
        h('Button', { text, automationText: id, onTap: action, marginTop: 12 })
      const label = (text: string, id: string) =>
        h('Label', { text, automationText: id, textWrap: true, marginTop: 8 })
      return () =>
        h('Frame', { automationText: 'shell-root' }, [
          h('Page', null, [
            h(ActionBar, { title: 'Holi' }),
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
              state.value.auth !== 'idle' ? button('Cancel', 'github-cancel', model.cancel) : null,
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
                ? button(
                    'Open saved vault',
                    'vault-open',
                    () => void model.openVault?.(state.value.vault!),
                  )
                : null,
            ]),
          ]),
        ])
    },
  })
}
