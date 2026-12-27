import {
  AccessibilityRole,
  AccessibilityState,
  type Frame,
  type NavigationData,
  type Page,
} from '@nativescript/core'
import {
  $navigateTo,
  ActionBar,
  defineComponent,
  h,
  nextTick,
  onUnmounted,
  ref,
  shallowRef,
} from 'nativescript-vue'
import type { VaultSelection } from './vault-selection-registry'
import type { NotesBrowser } from './notes-browser'
import type { createMobileShell, ShellState } from './shell-model'
import { createNotesBrowserView, refreshNotesBrowser, restorePageFocus } from './notes-browser-view'
import type { createNoteAssistance } from './note-assistance'
import type { createNoteAgentController } from './note-agent-controller'
import { createRetainedMergeView } from './retained-merge-view'

type Secondary = 'chooser' | 'settings'
type NotesRoot = { browser: NotesBrowser; remote: string; branch: string }

const dynamicType = { iosAccessibilityAdjustsFontSize: true }
const button = (text: string, id: string, onTap: () => void, isEnabled = true) =>
  h('Button', {
    key: id,
    text,
    automationText: id,
    onTap,
    isEnabled,
    accessible: true,
    accessibilityRole: AccessibilityRole.Button,
    accessibilityState: isEnabled ? AccessibilityState.Unchecked : AccessibilityState.Disabled,
    style: dynamicType,
  })
const label = (text: string, id: string) =>
  h('Label', { key: id, text, automationText: id, textWrap: true, style: dynamicType })

export function createShellView(
  factory: (publish: (state: ShellState) => void) => ReturnType<typeof createMobileShell>,
  summary?: ReturnType<typeof createNoteAssistance>,
  agent?: ReturnType<typeof createNoteAgentController>,
) {
  return defineComponent({
    name: 'HoliMobileShell',
    setup() {
      const state = shallowRef<ShellState>()
      const navigationError = ref(false)
      let frame: Frame | undefined
      let root: NotesRoot | undefined
      let overlay: { kind: Secondary; underlay: Page } | undefined
      let navigationPending = false
      let reconcileQueued = false
      let disposed = false
      let attemptedVault: VaultSelection | undefined

      const model = factory((next) => {
        const previous = state.value
        if (
          next.screen !== 'notes' ||
          next.browser !== previous?.browser ||
          next.vault?.remote !== previous?.vault?.remote ||
          next.vault?.branch !== previous?.vault?.branch
        ) {
          summary?.invalidate()
          agent?.dismiss()
        }
        state.value = next
        if (
          next.browser &&
          previous?.browser === next.browser &&
          ((previous.syncRunning && !next.syncRunning) ||
            (!previous.mergeOutcome && Boolean(next.mergeOutcome)))
        )
          refreshNotesBrowser(next.browser)
        scheduleReconcile()
      })
      state.value ??= model.getState()

      function navigate(start: (frame: Frame) => void) {
        if (!frame?.isLoaded || !frame.currentPage || navigationPending || disposed) return
        navigationPending = true
        try {
          start(frame)
        } catch (error) {
          navigationPending = false
          throw error
        }
      }

      function scheduleReconcile() {
        if (reconcileQueued || disposed) return
        reconcileQueued = true
        void nextTick(() => {
          reconcileQueued = false
          reconcile()
        })
      }

      function reconcile() {
        const snapshot = state.value
        if (!frame?.isLoaded || !frame.currentPage || navigationPending || disposed || !snapshot)
          return
        const { browser, vault, screen } = snapshot
        try {
          if (
            browser &&
            vault &&
            (root?.browser !== browser ||
              root.remote !== vault.remote ||
              root.branch !== vault.branch)
          ) {
            navigate((frame) => {
              $navigateTo(NotesView, {
                frame,
                clearHistory: true,
                props: { browser, remote: vault.remote },
              })
              root = { browser, remote: vault.remote, branch: vault.branch }
              overlay = undefined
              attemptedVault = undefined
            })
          } else if (root) {
            const desired =
              screen === 'settings' ? 'settings' : screen === 'notes' ? undefined : 'chooser'
            if (overlay && overlay.kind !== desired) {
              const underlay = overlay.underlay
              const entry = frame.backStack.find((entry) => entry.resolvedPage === underlay)
              if (!entry || !frame.canGoBack())
                throw new Error('Notes page is no longer in history')
              navigate((frame) => frame.goBack(entry))
            } else if (!overlay && desired) {
              navigate((frame) => {
                const underlay = frame.currentPage
                $navigateTo(desired === 'settings' ? SettingsView : ChooserView, {
                  frame,
                })
                overlay = { kind: desired, underlay }
              })
            }
          }
          navigationError.value = false
        } catch {
          navigationError.value = true
        }
      }

      const chooserBusy = (snapshot: ShellState) =>
        snapshot.vaultLoading || snapshot.acquisitionLoading

      const closeSecondary = (kind: Secondary) => {
        const snapshot = state.value!
        if (kind === 'settings') {
          if (snapshot.screen !== 'settings') return
          if (snapshot.auth !== 'idle') model.cancel()
          model.closeSecondary()
        } else {
          if (
            snapshot.screen === 'notes' ||
            snapshot.screen === 'settings' ||
            chooserBusy(snapshot)
          )
            return
          if (snapshot.auth !== 'idle') model.cancel()
          model.closePicker()
        }
      }

      const frameNavigating = (event: NavigationData) => {
        const owner = (frame = event.object as Frame)
        navigationPending = true
        if (!event.isBack || !owner.navigationQueueIsEmpty()) return
        const source = owner.currentPage
        const controller = source?.ios as UIViewController | undefined
        if (!source || !controller) return
        const focused: unknown = UIAccessibilityFocusedElement(null)
        const settle = () => {
          const coordinator = controller.transitionCoordinator
          if (!coordinator?.initiallyInteractive) return false
          return coordinator.animateAlongsideTransitionCompletion(
            () => {},
            (transition) => {
              if (!transition.cancelled || disposed) return
              navigationPending = false
              if (owner.currentPage === source) {
                if (focused instanceof UIView && focused.window && focused.isAccessibilityElement)
                  UIAccessibilityPostNotification(UIAccessibilityLayoutChangedNotification, focused)
                else source.accessibilityScreenChanged(true)
              }
              scheduleReconcile()
            },
          )
        }
        if (!settle()) void nextTick(settle)
      }

      const frameNavigated = (event: NavigationData) => {
        frame = event.object as Frame
        navigationPending = false
        if (event.isBack && overlay && frame.currentPage === overlay.underlay) {
          const { kind, underlay } = overlay
          overlay = undefined
          closeSecondary(kind)
          restorePageFocus(underlay, kind === 'settings' ? 'notes-settings' : 'notes-vaults')
        }
        scheduleReconcile()
      }

      const showSecondary = (kind: Secondary) => {
        if (navigationPending || !root || overlay || state.value?.browser !== root.browser) return
        if (kind === 'settings') model.showSettings()
        else model.showVaults()
      }

      const openRetainedMerge = async () => {
        const inspection = await model.inspectRetainedMerge()
        if (!inspection) return
        if (
          disposed ||
          navigationPending ||
          !frame?.isLoaded ||
          state.value?.screen !== 'settings'
        ) {
          model.dismissRetainedMerge(inspection)
          return
        }
        const MergeView = createRetainedMergeView(model, inspection)
        navigate((owner) => $navigateTo(MergeView, { frame: owner }))
      }

      const NotesView = createNotesBrowserView({
        navigate,
        showVaults: () => showSecondary('chooser'),
        showSettings: () => showSecondary('settings'),
        failed: () => navigationError.value,
        retry: scheduleReconcile,
        summary,
        agent,
      })

      const openVault = (selection: VaultSelection) => {
        if (navigationPending || chooserBusy(state.value!)) return
        attemptedVault = selection
        void model.openVault(selection)
      }
      const chooseRepository = (remote: string) => {
        if (state.value!.discoveryLoading) return
        const existing = state.value!.remembered.find(
          (selection) => selection.remote.toLowerCase() === remote.toLowerCase(),
        )
        if (existing) openVault(existing)
        else void model.chooseRepository(remote)
      }
      const retryVault = () => {
        if (attemptedVault) openVault(attemptedVault)
        else void model.restore()
      }
      const authControls = (state: ShellState) => [
        label(
          state.credentialAvailable ? 'GitHub credential available' : 'Not signed in to GitHub',
          'github-status',
        ),
        state.auth !== 'idle'
          ? h('StackLayout', { orientation: 'horizontal', marginTop: 12 }, [
              h('ActivityIndicator', { busy: true }),
              label(
                state.auth === 'starting'
                  ? 'Starting GitHub sign-in…'
                  : 'Waiting for GitHub authorization…',
                'github-auth-status',
              ),
            ])
          : null,
        state.auth === 'waiting' && state.code
          ? label(`Enter ${state.code} at github.com/login/device`, 'github-code')
          : null,
        state.authError ? label(state.authError, 'github-error') : null,
        state.credentialError ? label(state.credentialError, 'github-credential-error') : null,
        state.auth === 'idle' && !state.credentialAvailable
          ? button(
              state.authError ? 'Retry GitHub sign-in' : 'Sign in with GitHub',
              state.authError ? 'github-retry' : 'github-sign-in',
              () => void model.signIn(),
            )
          : null,
        state.verificationUri
          ? button(
              'Open GitHub verification',
              'github-open-browser',
              () => void model.openVerification(),
            )
          : null,
        state.auth !== 'idle' ? button('Cancel', 'github-cancel', model.cancel) : null,
        state.credentialAvailable
          ? button('Sign out', 'github-sign-out', () => void model.signOut(), !state.vaultLoading)
          : null,
      ]
      const vaultIdentity = (state: ShellState) =>
        label(
          state.vault
            ? `Vault: ${state.vault.remote} (${state.vault.branch})`
            : 'No saved vault is available offline.',
          'vault-status',
        )
      const navigationRecovery = () =>
        navigationError.value
          ? h('StackLayout', [
              label('This page could not be opened. Try again.', 'notes-open-error'),
              button('Retry navigation', 'notes-open-retry', scheduleReconcile),
            ])
          : null

      const secondaryPage = (
        title: string,
        close: (() => void) | null,
        children: (ReturnType<typeof h> | null)[],
        id: string,
        busy = false,
      ) =>
        h('Page', { automationText: id, style: dynamicType, enableSwipeBackNavigation: !busy }, [
          h(
            ActionBar,
            { title },
            close
              ? [
                  h('NavigationButton', {
                    text: 'Back',
                    visibility: busy ? 'collapse' : 'visible',
                    onTap: close,
                  }),
                ]
              : [],
          ),
          h(
            'ScrollView',
            { automationText: id === 'vault-chooser' ? 'shell-scroll' : 'settings-scroll' },
            [h('StackLayout', { padding: 24 }, children)],
          ),
        ])

      const renderChooser = (overlayPage: boolean) => {
        const snapshot = state.value!
        const busy = chooserBusy(snapshot)
        const atVaults = snapshot.screen === 'vaults' || snapshot.screen === 'notes'
        return secondaryPage(
          'Vaults',
          overlayPage ? () => closeSecondary('chooser') : null,
          [
            ...authControls(snapshot),
            vaultIdentity(snapshot),
            snapshot.vaultLoading
              ? h('StackLayout', { orientation: 'horizontal' }, [
                  h('ActivityIndicator', { busy: true }),
                  label(
                    attemptedVault ? 'Opening saved vault…' : 'Checking saved vault…',
                    'vault-loading',
                  ),
                ])
              : null,
            snapshot.vaultError ? label(snapshot.vaultError, 'vault-error') : null,
            navigationRecovery(),
            snapshot.vaultError ? button('Retry vault', 'vault-retry', retryVault, !busy) : null,
            ...(atVaults
              ? snapshot.remembered
                  .filter(
                    (selection) =>
                      selection.remote !== snapshot.vault?.remote ||
                      selection.branch !== snapshot.vault.branch,
                  )
                  .map((selection) =>
                    button(
                      `Open ${selection.remote} (${selection.branch}) offline`,
                      `vault-open-${selection.remote.replace('/', '-')}`,
                      () => openVault(selection),
                      !busy,
                    ),
                  )
              : []),
            atVaults
              ? button('Add vault', 'vault-add', () => void model.showRepositories(), !busy)
              : null,
            overlayPage || !atVaults
              ? button(
                  overlayPage ? 'Cancel' : 'Close picker',
                  'vault-picker-close',
                  () => closeSecondary('chooser'),
                  !busy,
                )
              : null,
            snapshot.screen === 'repositories'
              ? h('StackLayout', { key: 'repository-picker' }, [
                  label('GitHub repositories', 'repository-heading'),
                  snapshot.discoveryLoading
                    ? h('ActivityIndicator', {
                        busy: true,
                        automationText: 'repository-loading',
                      })
                    : null,
                  snapshot.discoveryError
                    ? label(snapshot.discoveryError, 'repository-error')
                    : null,
                  !snapshot.discoveryLoading
                    ? button(
                        'Refresh repositories',
                        'repository-refresh',
                        () => void model.showRepositories(),
                      )
                    : null,
                  ...snapshot.repositories.map((repo) =>
                    button(
                      `${repo.remote} · ${repo.private ? 'Private' : 'Public'}${repo.canPush ? '' : ' · Read only'}`,
                      `repository-${repo.remote.replace('/', '-')}`,
                      () => chooseRepository(repo.remote),
                      repo.canPush && !snapshot.discoveryLoading,
                    ),
                  ),
                  !snapshot.discoveryLoading &&
                  !snapshot.discoveryError &&
                  snapshot.repositories.length === 0
                    ? label('No repositories found. Refresh to try again.', 'repository-empty')
                    : null,
                ])
              : null,
            snapshot.screen === 'branches'
              ? h('StackLayout', { key: 'branch-picker' }, [
                  button(
                    'Back to repositories',
                    'branch-back',
                    model.backToRepositories,
                    !snapshot.acquisitionLoading,
                  ),
                  label(`Branches for ${snapshot.repository?.remote ?? ''}`, 'branch-heading'),
                  snapshot.discoveryLoading
                    ? h('ActivityIndicator', {
                        busy: true,
                        automationText: 'branch-loading',
                      })
                    : null,
                  snapshot.discoveryError ? label(snapshot.discoveryError, 'branch-error') : null,
                  !snapshot.discoveryLoading && !snapshot.acquisitionLoading
                    ? button(
                        'Refresh branches',
                        'branch-refresh',
                        () =>
                          snapshot.repository &&
                          void model.chooseRepository(snapshot.repository.remote),
                      )
                    : null,
                  ...snapshot.branches.map((branch) =>
                    button(
                      `${branch}${snapshot.branch === branch ? ' ✓' : ''}`,
                      `branch-${branch}`,
                      () => model.chooseBranch(branch),
                      !snapshot.acquisitionLoading && !snapshot.discoveryLoading,
                    ),
                  ),
                  !snapshot.discoveryLoading &&
                  !snapshot.discoveryError &&
                  snapshot.branches.length === 0
                    ? label('No branches found. Refresh to try again.', 'branch-empty')
                    : null,
                  snapshot.acquisitionError
                    ? label(snapshot.acquisitionError, 'acquisition-error')
                    : null,
                  snapshot.acquisitionLoading
                    ? button(
                        snapshot.acquisitionCancelling
                          ? 'Cancelling acquisition…'
                          : 'Cancel acquisition',
                        'acquisition-cancel',
                        model.cancelAcquisition,
                        !snapshot.acquisitionCancelling,
                      )
                    : button(
                        'Acquire vault',
                        'acquisition-start',
                        () => {
                          if (!navigationPending) void model.acquireVault()
                        },
                        Boolean(snapshot.branch) && !snapshot.discoveryLoading,
                      ),
                  snapshot.acquisitionLoading
                    ? h('ActivityIndicator', {
                        busy: true,
                        automationText: 'acquisition-loading',
                      })
                    : null,
                ])
              : null,
          ],
          'vault-chooser',
          busy,
        )
      }
      const ChooserView = defineComponent({
        name: 'HoliVaultChooser',
        setup: () => () => renderChooser(true),
      })
      const SettingsView = defineComponent({
        name: 'HoliMobileSettings',
        setup: () => () => {
          const snapshot = state.value!
          return secondaryPage(
            'Settings',
            () => closeSecondary('settings'),
            [
              ...authControls(snapshot),
              vaultIdentity(snapshot),
              navigationRecovery(),
              ...(snapshot.vault
                ? [
                    snapshot.mergeOutcome
                      ? label(
                          snapshot.mergeOutcome === 'merged' ? 'Merged locally' : 'Aborted locally',
                          'merge-outcome',
                        )
                      : null,
                    snapshot.syncStatus === 'conflict'
                      ? button(
                          snapshot.retainedMergeLoading
                            ? 'Inspecting retained conflict…'
                            : 'Inspect retained conflict',
                          'vault-conflict-open',
                          () => void openRetainedMerge(),
                          !snapshot.retainedMergeLoading &&
                            !snapshot.recoveryRunning &&
                            !snapshot.syncRunning,
                        )
                      : null,
                    snapshot.retainedMergeError
                      ? label(
                          `${snapshot.retainedMergeError} Refresh the retained conflict inspection to retry.`,
                          'merge-error',
                        )
                      : null,
                    label(
                      snapshot.syncStatus === 'unknown'
                        ? 'Not synced this session'
                        : snapshot.syncStatus === 'complete'
                          ? 'Sync complete'
                          : snapshot.syncStatus === 'offline'
                            ? 'Offline'
                            : snapshot.syncStatus === 'cancelled'
                              ? 'Cancelled'
                              : snapshot.syncStatus === 'permission'
                                ? 'No write access — local work is pending'
                                : snapshot.syncStatus === 'syncing'
                                  ? 'Syncing…'
                                  : snapshot.syncStatus === 'conflict'
                                    ? 'Pending — resolve conflict'
                                    : 'Pending',
                      'vault-sync-status',
                    ),
                    snapshot.syncRunning
                      ? button('Cancel sync', 'vault-sync-cancel', model.cancelSync)
                      : button(
                          snapshot.syncStatus === 'offline' || snapshot.syncStatus === 'cancelled'
                            ? 'Retry sync'
                            : 'Sync now',
                          snapshot.syncStatus === 'offline' || snapshot.syncStatus === 'cancelled'
                            ? 'vault-sync-retry'
                            : 'vault-sync-start',
                          () => void model.syncVault(),
                          !snapshot.recoveryRunning && !snapshot.retainedMergeLoading,
                        ),
                  ]
                : []),
            ],
            'mobile-settings',
          )
        },
      })

      void model.restore()
      onUnmounted(() => {
        disposed = true
        summary?.invalidate()
        agent?.dismiss()
        model.dispose()
      })
      return () =>
        h(
          'Frame',
          {
            automationText: 'shell-root',
            onNavigatingTo: frameNavigating,
            onNavigatedTo: frameNavigated,
            onLoaded: scheduleReconcile,
          },
          [renderChooser(false)],
        )
    },
  })
}
