import {
  AccessibilityRole,
  AccessibilityState,
  type EventData,
  type Frame,
  type ItemEventData,
  type ListView as NativeListView,
  type Page,
  type TextField as NativeTextField,
} from '@nativescript/core'
import { copyToClipboard } from '@nativescript/core/utils'
import {
  $navigateTo,
  ActionBar,
  ListView,
  computed,
  defineComponent,
  h,
  nextTick,
  onUnmounted,
  ref,
  type PropType,
} from 'nativescript-vue'
import { vaultRelPath, type VaultRelPath } from '@holi/shared/mobile-path-safety'
import { createCancellation } from './device-auth'
import type { NoteDraftHandle, NoteDraftState, NoteMoveResult } from './note-drafts'
import type { createNoteAssistance } from './note-assistance'
import type { createNoteAgentController, NoteAgentState } from './note-agent-controller'
import type { NotesBrowser } from './notes-browser'
import { createNotesSearch, type NotesSearchState } from './notes-search'
import { useNoteFormViewport } from './note-form-viewport'

type Row = { path: VaultRelPath; kind: 'folder' | 'note' }
type Collection = 'recents' | 'favourites'
type Navigation = {
  navigate: (start: (frame: Frame) => void) => void
  showVaults: () => void
  showSettings: () => void
  failed: () => boolean
  retry: () => void
  summary?: ReturnType<typeof createNoteAssistance>
  agent?: ReturnType<typeof createNoteAgentController>
}

const dynamicType = { iosAccessibilityAdjustsFontSize: true }
const name = (path: string) => path.split('/').at(-1) ?? path
const collectionTitle = { recents: 'Recents', favourites: 'Favourites' }
const button = (text: string, id: string, onTap: () => void, isEnabled = true, symbol?: string) =>
  h('Button', {
    key: symbol ? `${id}:${symbol}` : id,
    text: symbol ? '' : text,
    automationText: id,
    accessibilityLabel: text,
    onLoaded: symbol
      ? (event: EventData) => {
          const native = (event.object as unknown as { ios: UIButton }).ios
          const image = UIImage.systemImageNamed(symbol)
          if (image) native.setImageForState(image, 0)
          else native.setTitleForState(text, 0)
        }
      : undefined,
    onTap,
    isEnabled,
    accessible: true,
    accessibilityRole: AccessibilityRole.Button,
    accessibilityState: isEnabled ? AccessibilityState.Unchecked : AccessibilityState.Disabled,
    style: {
      ...dynamicType,
      minHeight: 44,
      ...(symbol ? { width: 44, minWidth: 44, maxWidth: 44, height: 44, maxHeight: 44 } : {}),
    },
  })
const label = (text: string, id: string) =>
  h('Label', { text, automationText: id, textWrap: true, style: dynamicType })
const spinner = (id = 'notes-loading') => h('ActivityIndicator', { busy: true, automationText: id })
function accessibleView(root: UIView, id: string): UIView | undefined {
  if (root.hidden || !root.window) return
  if (
    root.accessibilityIdentifier === id &&
    root.isAccessibilityElement &&
    isVisibleInScrollView(root)
  )
    return root
  const children = root.subviews
  for (let index = 0; index < children.count; index++) {
    const match = accessibleView(children.objectAtIndex(index), id)
    if (match) return match
  }
}

export function restorePageFocus(page: Page, id: string, fallback?: string) {
  if (!UIAccessibilityIsVoiceOverRunning() && !UIAccessibilityIsSwitchControlRunning()) return
  void nextTick(() => {
    if (page.frame?.currentPage !== page) return
    const controller = page.ios as UIViewController
    const view = controller.view
    const bar = controller.navigationController?.navigationBar
    view.layoutIfNeeded()
    bar?.layoutIfNeeded()
    const target = accessibleView(view, id) ?? (bar && accessibleView(bar, id))
    const focus = target ?? (fallback && accessibleView(view, fallback))
    if (focus) UIAccessibilityPostNotification(UIAccessibilityLayoutChangedNotification, focus)
  })
}

function isVisibleInScrollView(target: UIView) {
  for (let ancestor = target.superview; ancestor; ancestor = ancestor.superview) {
    if (
      ancestor instanceof UIScrollView &&
      !CGRectIntersectsRect(ancestor.bounds, target.convertRectToView(target.bounds, ancestor))
    )
      return false
  }
  return true
}

const mutations = new WeakMap<NotesBrowser, Set<() => void>>()
export const refreshNotesBrowser = (browser: NotesBrowser) =>
  mutations.get(browser)?.forEach((notify) => notify())

export function createNotesBrowserView(navigation: Navigation) {
  const vaultProps = {
    browser: { type: Object as PropType<NotesBrowser>, required: true },
    remote: { type: String, required: true },
  } as const

  const action = (text: string, id: string, caption: string, onTap: () => void) =>
    h('ActionItem', { 'ios.position': 'right', onTap }, [
      h('Button', {
        text,
        automationText: id,
        accessibilityLabel: caption,
        accessible: true,
        style: { ...dynamicType, minWidth: 44, minHeight: 44 },
        onTap,
      }),
    ])

  function pageNavigation() {
    const retry = ref<(() => void) | null>(null)
    const run = (start: (frame: Frame) => void) => {
      try {
        navigation.navigate(start)
        retry.value = null
      } catch {
        retry.value = () => run(start)
      }
    }
    return {
      run,
      header: (title: string, nested: boolean, vaultLabel: string, canGoBack = true) =>
        h(
          ActionBar,
          { title },
          {
            default: () => [
              nested
                ? h('NavigationButton', {
                    text: 'Back',
                    automationText: 'notes-back',
                    visibility: canGoBack ? 'visible' : 'collapse',
                    onTap: () => {
                      if (canGoBack) run((frame) => frame.goBack())
                    },
                  })
                : null,
              action('⚙', 'notes-settings', 'Settings', navigation.showSettings),
              action(vaultLabel, 'notes-vaults', 'Switch vault', navigation.showVaults),
            ],
          },
        ),
      recovery: () =>
        retry.value || navigation.failed()
          ? h('StackLayout', [
              label('This page could not be opened. Try again.', 'notes-navigation-error'),
              button('Retry navigation', 'notes-navigation-retry', retry.value ?? navigation.retry),
            ])
          : null,
    }
  }

  const changed = refreshNotesBrowser

  const NoteLocationView = defineComponent({
    name: 'HoliNoteLocation',
    props: {
      ...vaultProps,
      path: { type: String, required: true },
      onMoved: { type: Function as PropType<(result: NoteMoveResult) => void>, required: true },
    },
    setup(props) {
      const nav = pageNavigation()
      const title = ref(name(props.path).replace(/\.md$/i, ''))
      const folder = ref<VaultRelPath | null>(
        props.path.includes('/')
          ? vaultRelPath(props.path.slice(0, props.path.lastIndexOf('/')))
          : null,
      )
      const folders = ref<VaultRelPath[]>([])
      const foldersLoading = ref(true)
      const foldersError = ref('')
      const error = ref('')
      const pending = ref(false)
      const result = ref<NoteMoveResult | null>(null)
      let active = false
      let navigationEpoch = 0
      let page: Page | undefined
      const viewport = useNoteFormViewport()
      const loadFolders = async () => {
        foldersLoading.value = true
        foldersError.value = ''
        try {
          const found: VaultRelPath[] = []
          const visit = async (parent: VaultRelPath | null) => {
            for (const child of (await props.browser.folder(parent)).folders) {
              found.push(child)
              await visit(child)
            }
          }
          await visit(null)
          folders.value = found
        } catch (reason) {
          foldersError.value =
            reason instanceof Error ? reason.message : 'Locations could not be loaded.'
        } finally {
          foldersLoading.value = false
        }
      }
      const finish = () => {
        if (!active || !result.value || pending.value) return
        page?.ios?.view?.endEditing(true)
        nav.run((frame) => frame.goBack())
      }
      let titleInput: NativeTextField | undefined
      const submit = async () => {
        if (!active || pending.value || result.value || foldersLoading.value || foldersError.value)
          return
        const wasEditing = Boolean(titleInput?.ios?.isFirstResponder)
        pending.value = true
        const submittedEpoch = navigationEpoch
        error.value = ''
        try {
          const moved = await props.browser.moveNote(
            vaultRelPath(props.path),
            folder.value,
            title.value,
          )
          result.value = moved
          page?.ios?.view?.endEditing(true)
          props.onMoved(moved)
          changed(props.browser)
        } catch (reason) {
          if (!result.value)
            error.value = reason instanceof Error ? reason.message : 'Note could not be moved.'
        } finally {
          pending.value = false
          if (wasEditing && !result.value && error.value)
            void nextTick(() => {
              if (active && submittedEpoch === navigationEpoch && !pending.value && !result.value)
                titleInput?.focus()
            })
        }
        if (
          result.value &&
          active &&
          submittedEpoch === navigationEpoch &&
          !result.value.metadataError &&
          !result.value.recoveryError
        )
          finish()
      }
      const retryRecovery = async () => {
        if (pending.value || (!result.value && !error.value)) return
        pending.value = true
        error.value = ''
        try {
          const recovered = await props.browser.retryMoveRecovery(
            result.value?.path ?? vaultRelPath(props.path),
          )
          result.value = recovered
          props.onMoved(recovered)
          changed(props.browser)
        } catch (reason) {
          error.value =
            reason instanceof Error ? reason.message : 'Recovery could not be completed.'
        } finally {
          pending.value = false
        }
      }
      return () =>
        h(
          'Page',
          {
            automationText: 'note-location-page',
            style: dynamicType,
            enableSwipeBackNavigation: !pending.value,
            onNavigatedTo: (event: EventData) => {
              active = true
              page = event.object as Page
              viewport.startObservingKeyboard()
              if (foldersLoading.value) void loadFolders()
            },
            onNavigatedFrom: () => {
              active = false
              navigationEpoch++
              viewport.stopObservingKeyboard()
            },
            onUnloaded: () => {
              active = false
              navigationEpoch++
              viewport.stopObservingKeyboard()
            },
          },
          [
            nav.header('Title and location', true, 'Vaults', !pending.value),
            h(
              'GridLayout',
              {
                paddingBottom: viewport.keyboardInset.value,
                onLoaded: viewport.layoutKeyboardViewport,
                onLayoutChanged: viewport.layoutKeyboardViewport,
              },
              [
                h('ScrollView', [
                  h('StackLayout', { padding: 20 }, [
                    result.value
                      ? h('StackLayout', [
                          label(
                            `Moved to ${result.value.path} on this device.`,
                            'note-location-success',
                          ),
                          result.value.metadataError
                            ? label(result.value.metadataError, 'note-location-metadata-error')
                            : null,
                          result.value.recoveryError
                            ? label(result.value.recoveryError, 'note-location-recovery-error')
                            : null,
                          result.value.metadataError || result.value.recoveryError
                            ? button(
                                'Retry bookkeeping',
                                'note-location-retry',
                                retryRecovery,
                                !pending.value,
                              )
                            : null,
                          button('Return to note', 'note-location-open', finish, !pending.value),
                        ])
                      : h('StackLayout', [
                          label('Title (filename only)', 'note-location-title-label'),
                          h('TextField', {
                            text: title.value,
                            automationText: 'note-location-title',
                            accessibilityLabel: 'Note title',
                            onLoaded: (event: EventData) => {
                              titleInput = event.object as NativeTextField
                            },
                            onUnloaded: () => {
                              titleInput = undefined
                            },
                            autocorrect: false,
                            autocapitalizationType: 'none',
                            returnKeyType: 'done',
                            isEnabled: !pending.value,
                            style: { ...dynamicType, minHeight: 44 },
                            onReturnPress: () => page?.ios?.view?.endEditing(true),
                            onTextChange: (event: {
                              value?: string
                              object?: { text?: string }
                            }) => {
                              title.value = event.value ?? event.object?.text ?? ''
                            },
                          }),
                          label(
                            `Location: ${folder.value ?? 'Vault root'}`,
                            'note-location-selected',
                          ),
                          foldersLoading.value ? spinner('note-location-loading') : null,
                          foldersError.value
                            ? h('StackLayout', [
                                label(foldersError.value, 'note-location-folders-error'),
                                button(
                                  'Retry locations',
                                  'note-location-folders-retry',
                                  loadFolders,
                                ),
                              ])
                            : null,
                          ...[null, ...folders.value].map((path) =>
                            button(
                              `${folder.value === path ? 'Selected: ' : ''}${path ?? 'Vault root'}`,
                              `note-location-folder-${path ?? 'root'}`,
                              () => {
                                folder.value = path
                              },
                              !pending.value,
                            ),
                          ),
                          button(
                            'Save title and location',
                            'note-location-save',
                            submit,
                            !pending.value && !foldersLoading.value && !foldersError.value,
                          ),
                          button(
                            'Cancel',
                            'note-location-cancel',
                            () => {
                              if (!pending.value) {
                                page?.ios?.view?.endEditing(true)
                                nav.run((frame) => frame.goBack())
                              }
                            },
                            !pending.value,
                          ),
                        ]),
                    error.value
                      ? h('StackLayout', [
                          label(error.value, 'note-location-error'),
                          !result.value
                            ? button(
                                'Check relocation recovery',
                                'note-location-check-recovery',
                                retryRecovery,
                                !pending.value,
                              )
                            : null,
                        ])
                      : null,
                    nav.recovery(),
                  ]),
                ]),
              ],
            ),
          ],
        )
    },
  })

  const NoteView = defineComponent({
    name: 'HoliNoteSource',
    props: {
      ...vaultProps,
      path: { type: String, required: true },
      onRelocated: { type: Function as PropType<(path: VaultRelPath) => void>, default: undefined },
    },
    setup(props) {
      const nav = pageNavigation()
      const path = ref(vaultRelPath(props.path))
      const text = ref<string | null>(null)
      const draftState = ref<NoteDraftState | null>(null)
      const draftOpenError = ref<string | null>(null)
      let draft: NoteDraftHandle | undefined
      let editor: UITextView | undefined
      let unsubscribeDraft: (() => void) | undefined
      const summaryState = ref(
        navigation.summary?.getState() ?? { phase: 'idle' as const, text: '' },
      )
      const summaryOwner = {}
      const agentState = ref<NoteAgentState>({ phase: 'idle', text: '' })
      const agentQuestion = ref('')
      const agentSelection = ref(false)
      const agentViewport = useNoteFormViewport()
      let unsubscribeAgent: (() => void) | undefined
      let unsubscribeSummary: (() => void) | undefined
      const loading = ref(true)
      const contentError = ref(false)
      const metadataLoading = ref(false)
      const metadataLoadError = ref(false)
      const recentError = ref(false)
      const favourite = ref<boolean | null>(null)
      const failedFavourite = ref<boolean | null>(null)
      let active = false
      let mounted = true
      const eligible = ref(false)
      let controller: ReturnType<typeof createCancellation> | undefined

      let invalidated = false
      const reloadCleanNote = () => {
        const state = draft?.getState()
        if (state?.dirty || state?.saving || state?.error) return
        if (!active) {
          invalidated = true
          return
        }
        invalidated = false
        controller?.abort()
        controller = undefined
        text.value = null
        void read()
      }
      const updates = mutations.get(props.browser) ?? new Set<() => void>()
      mutations.set(props.browser, updates)
      updates.add(reloadCleanNote)
      onUnmounted(() => updates.delete(reloadCleanNote))
      const activate = (candidate: Page | undefined) => {
        if (!candidate || candidate.frame?.currentPage !== candidate) return
        if (navigation.agent) agentViewport.startObservingKeyboard()
        notePage = candidate
        active = true
        eligible.value = true
        unsubscribeSummary ??= navigation.summary?.subscribe((next) => {
          summaryState.value = next
        })
        unsubscribeAgent ??= navigation.agent?.subscribe((next) => {
          agentState.value = next
          if (next.phase === 'idle') agentQuestion.value = ''
        })
        if (invalidated) reloadCleanNote()
        else if (text.value === null && !contentError.value) void read()
      }
      const read = async () => {
        if (!active || controller) return
        const request = (controller = createCancellation())
        const initial = text.value === null
        if (initial) {
          loading.value = true
          contentError.value = false
        } else metadataLoading.value = true
        try {
          const note = await props.browser.note(path.value, request.signal)
          if (controller !== request) return
          if (initial) text.value = note.text
          if (note.draft) {
            if (draft && note.draft !== draft) navigation.agent?.dismiss()
            navigation.summary?.invalidate(summaryOwner)
            unsubscribeDraft?.()
            draft = note.draft
            draftOpenError.value = null
            unsubscribeDraft = draft.subscribe((state) => {
              draftState.value = state
              text.value =
                !state.editable && state.durability === 'memory-only' && !state.currentLFBody
                  ? note.text
                  : state.currentLFBody
            })
          } else if (initial) {
            draftOpenError.value = note.draftError ?? null
          }
          favourite.value = note.favourite
          metadataLoadError.value = note.metadataError === 'load'
          if (!metadataLoadError.value) recentError.value = note.metadataError === 'recent'
        } catch {
          if (controller === request && initial) contentError.value = true
        } finally {
          if (controller === request) {
            controller = undefined
            loading.value = false
            metadataLoading.value = false
          }
        }
      }
      const leave = () => {
        agentViewport.stopObservingKeyboard()
        active = false
        eligible.value = false
        controller?.abort()
        controller = undefined
        metadataLoading.value = false
      }
      onUnmounted(() => {
        leave()
        navigation.summary?.invalidate(summaryOwner)
        navigation.agent?.dismiss()
        unsubscribeAgent?.()
        unsubscribeSummary?.()
        editor = undefined
        unsubscribeDraft?.()
        unsubscribeDraft = undefined
      })

      let notePage: Page | undefined
      const noteBodyHeight = ref(0)
      const moveWarning = ref<NoteMoveResult | null>(null)
      const movePending = computed(
        () => !!moveWarning.value || !!draftState.value?.relocationPending,
      )
      const recoveringMove = ref(false)
      const recoveryError = ref('')
      onUnmounted(() => {
        mounted = false
      })
      let locationReturned = false
      const moved = (result: NoteMoveResult) => {
        if (!mounted) return
        moveWarning.value = result.metadataError || result.recoveryError ? result : null
        path.value = result.path
        unsubscribeDraft?.()
        draft = result.draft
        unsubscribeDraft = draft.subscribe((state) => {
          draftState.value = state
          if (state.editable || state.durability !== 'memory-only' || state.currentLFBody)
            text.value = state.currentLFBody
        })
        props.onRelocated?.(result.path)
        if (active) void read()
      }
      const recoverMove = async () => {
        if (recoveringMove.value || !movePending.value) return
        recoveringMove.value = true
        recoveryError.value = ''
        try {
          moved(await props.browser.retryMoveRecovery(path.value))
          changed(props.browser)
        } catch (reason) {
          recoveryError.value =
            reason instanceof Error ? reason.message : 'Recovery could not be completed.'
        } finally {
          recoveringMove.value = false
        }
      }
      const openLocation = () => {
        if (movePending.value || recoveringMove.value) return
        notePage?.ios?.view?.endEditing(true)
        nav.run((frame) => {
          locationReturned = true
          $navigateTo(NoteLocationView, {
            frame,
            props: {
              browser: props.browser,
              remote: props.remote,
              path: path.value,
              onMoved: moved,
            },
          })
        })
      }

      const summaryReason = (reason: string | undefined, kind?: 'summary' | 'explanation') => {
        if (kind === 'explanation' && reason === 'simulator-inference-unavailable')
          return 'On-device explanation is unavailable in the iOS simulator.'
        if (kind === 'explanation' && reason === 'device-not-eligible')
          return 'This device does not support on-device explanation.'
        if (kind === 'explanation' && reason === 'apple-intelligence-not-enabled')
          return 'Turn on Apple Intelligence in Settings to explain selections.'
        if (kind === 'explanation' && reason === 'model-not-ready')
          return 'The on-device model is still preparing. Try again shortly.'
        if (kind === 'explanation' && reason === 'unknown')
          return 'On-device explanation is currently unavailable.'
        if (kind === 'explanation' && reason === 'Cancelled') return 'Explanation was cancelled.'
        if (kind === 'explanation' && reason === 'Select text in an editable note to explain.')
          return reason
        if (reason === 'device-not-eligible')
          return 'This device does not support on-device summarisation.'
        if (reason === 'simulator-inference-unavailable')
          return 'On-device summarisation is unavailable in the iOS simulator.'
        if (reason === 'apple-intelligence-not-enabled')
          return 'Turn on Apple Intelligence in Settings to summarise notes.'
        if (reason === 'model-not-ready')
          return 'The on-device model is still preparing. Try again shortly.'
        if (reason === 'unknown') return 'On-device summarisation is currently unavailable.'
        if (reason === 'Cancelled') return 'Summarisation was cancelled.'
        return reason === 'Open an editable note with text to summarise.'
          ? reason
          : 'The note could not be summarised. Try again.'
      }
      const startSummary = () => {
        const currentDraft = draft
        const currentPath = path.value
        if (!active || !currentDraft || !navigation.summary) return
        navigation.summary.summarise({
          owner: summaryOwner,
          draft: currentDraft,
          isCurrent: () => active && path.value === currentPath && draft === currentDraft,
        })
      }
      const explainSelection = () => {
        const currentDraft = draft
        const currentPath = path.value
        const view = editor
        if (!active || !currentDraft || !view || !navigation.summary) return
        const body = view.text ?? ''
        const range = view.selectedRange
        navigation.summary.explainSelection({
          owner: summaryOwner,
          draft: currentDraft,
          isCurrent: () => active && path.value === currentPath && draft === currentDraft,
          selection: { body, location: range.location, length: range.length },
        })
        view.endEditing(true)
      }
      const dismissSummary = () => navigation.summary?.cancel(summaryOwner)
      const agentSurface = (event: EventData) => {
        const native = (event.object as unknown as { ios: UIView }).ios
        native.backgroundColor = UIColor.secondarySystemBackgroundColor
        native.layer.cornerRadius = 16
        native.clipsToBounds = true
      }
      const openAgent = (selectionOnly = false) => {
        const currentDraft = draft
        const view = editor
        if (!active || !currentDraft || !navigation.agent) return
        const body = view?.text ?? draftState.value?.currentLFBody ?? ''
        const range = view?.selectedRange
        if (selectionOnly && (!range || range.length <= 0)) return
        const selection =
          range && range.length > 0
            ? { body, location: range.location, length: range.length }
            : undefined
        agentSelection.value = Boolean(selection)
        const currentPath = path.value
        view?.endEditing(true)
        navigation.agent.open(
          currentPath,
          currentDraft,
          selection,
          () => active && path.value === currentPath && draft === currentDraft,
        )
      }
      const askAgent = () => {
        if (!agentQuestion.value.trim()) return
        navigation.agent?.ask(agentQuestion.value)
        agentQuestion.value = ''
      }
      const setFavourite = (desired: boolean) => {
        if (!active || metadataLoading.value || movePending.value || recoveringMove.value) return
        try {
          const outcome = props.browser.setFavourite(path.value, desired)
          favourite.value = outcome.favourite
          failedFavourite.value =
            outcome.metadataError || outcome.favourite === null ? desired : null
        } catch {
          failedFavourite.value = desired
        }
      }

      return () => {
        const readMetadataError = metadataLoadError.value || recentError.value
        const metadataErrors = [
          metadataLoadError.value ? 'Note metadata could not be loaded.' : '',
          recentError.value ? 'This note could not be added to Recents.' : '',
          failedFavourite.value !== null ? 'The favourite could not be saved.' : '',
        ].filter(Boolean)
        const draftError = draft ? draftState.value?.error : draftOpenError.value
        const noteGrid = {
          rows: 'auto,*',
          paddingBottom: agentViewport.keyboardInset.value,
          onLoaded: agentViewport.layoutKeyboardViewport,
          onLayoutChanged: agentViewport.layoutKeyboardViewport,
        }
        const saveStatus =
          draftError ??
          (draftState.value?.saving
            ? 'Saving to this device…'
            : draftState.value?.durability === 'saved-file'
              ? 'Saved on this device'
              : draftState.value?.durability === 'durable-draft'
                ? 'Draft kept on this device'
                : draftState.value
                  ? 'Text only in memory'
                  : 'Draft editing unavailable')
        return h(
          'Page',
          {
            automationText: 'note-page',
            style: dynamicType,
            onLoaded: (event: EventData) => {
              activate(event.object as Page)
            },
            onNavigatedTo: (event: EventData) => {
              activate(event.object as Page)
              if (locationReturned) {
                locationReturned = false
                void read()
                restorePageFocus(event.object as Page, 'note-location', 'note-source')
              }
            },
            onNavigatedFrom: () => {
              leave()
              navigation.agent?.dismiss()
              navigation.summary?.invalidate(summaryOwner)
            },
            onUnloaded: (event: EventData) => {
              const page = event.object as Page
              if (page.frame?.currentPage === page) return
              leave()
              navigation.agent?.dismiss()
              navigation.summary?.invalidate(summaryOwner)
            },
          },
          [
            nav.header(name(path.value), true, 'Vaults'),
            h('GridLayout', noteGrid, [
              h('StackLayout', { row: 0 }, [
                nav.recovery(),
                movePending.value
                  ? h('StackLayout', [
                      !moveWarning.value
                        ? label(
                            'Relocation bookkeeping requires recovery.',
                            'note-move-recovery-error',
                          )
                        : null,
                      moveWarning.value?.metadataError
                        ? label(moveWarning.value.metadataError, 'note-move-metadata-error')
                        : null,
                      moveWarning.value?.recoveryError
                        ? label(moveWarning.value.recoveryError, 'note-move-recovery-error')
                        : null,
                      recoveryError.value
                        ? label(recoveryError.value, 'note-move-retry-error')
                        : null,
                      button(
                        'Retry relocation bookkeeping',
                        'note-move-retry',
                        recoverMove,
                        !recoveringMove.value,
                      ),
                    ])
                  : null,
                text.value !== null
                  ? h('StackLayout', { orientation: 'horizontal' }, [
                      props.browser.canMoveNotes
                        ? button(
                            'Title and location',
                            'note-location',
                            openLocation,
                            !draftState.value?.saving &&
                              !movePending.value &&
                              !recoveringMove.value,
                            'folder',
                          )
                        : null,
                      button(
                        favourite.value === null
                          ? 'Favourite unavailable'
                          : favourite.value
                            ? 'Remove favourite'
                            : 'Add favourite',
                        'note-favourite',
                        () => {
                          if (favourite.value !== null) setFavourite(!favourite.value)
                        },
                        favourite.value !== null &&
                          !metadataLoading.value &&
                          !movePending.value &&
                          !recoveringMove.value,
                        favourite.value ? 'star.fill' : 'star',
                      ),
                    ])
                  : null,
                metadataErrors.length
                  ? h('StackLayout', [
                      ...metadataErrors.map((message, index) =>
                        label(
                          message,
                          index === 0 ? 'note-metadata-error' : `note-metadata-error-${index}`,
                        ),
                      ),
                      metadataLoading.value ? spinner('note-metadata-loading') : null,
                      readMetadataError
                        ? button(
                            'Retry note metadata',
                            'note-metadata-retry',
                            () => void read(),
                            !metadataLoading.value,
                          )
                        : null,
                      failedFavourite.value !== null
                        ? button(
                            'Retry saving favourite',
                            readMetadataError ? 'note-favourite-retry' : 'note-metadata-retry',
                            () => {
                              if (failedFavourite.value !== null)
                                setFavourite(failedFavourite.value)
                            },
                            !metadataLoading.value && !movePending.value && !recoveringMove.value,
                          )
                        : null,
                    ])
                  : null,
              ]),
              h(
                'GridLayout',
                {
                  row: 1,
                  onLayoutChanged: (event: EventData) => {
                    const height = (
                      event.object as unknown as { getActualSize: () => { height: number } }
                    ).getActualSize().height
                    if (height > 0) noteBodyHeight.value = height
                  },
                },
                [
                  loading.value
                    ? spinner()
                    : contentError.value
                      ? h('StackLayout', [
                          label('This note could not be read.', 'notes-error'),
                          button('Retry', 'notes-retry', () => void read()),
                        ])
                      : h('GridLayout', { rows: 'auto,*' }, [
                          h('StackLayout', { row: 0 }, [
                            navigation.summary && summaryState.value.phase === 'idle'
                              ? h('StackLayout', { orientation: 'horizontal' }, [
                                  button(
                                    'Summarise note',
                                    'note-summary-start',
                                    startSummary,
                                    eligible.value && Boolean(draft) && !movePending.value,
                                    'text.alignleft',
                                  ),
                                  button(
                                    'Explain selection',
                                    'note-explain-selection',
                                    explainSelection,
                                    eligible.value && Boolean(draft) && !movePending.value,
                                    'text.quote',
                                  ),
                                  navigation.agent
                                    ? button(
                                        'Ask AI about selection',
                                        'note-agent-selection',
                                        () => openAgent(true),
                                        eligible.value && Boolean(draft) && !movePending.value,
                                        'sparkles',
                                      )
                                    : null,
                                ])
                              : null,
                            summaryState.value.phase !== 'idle'
                              ? h(
                                  'GridLayout',
                                  {
                                    rows: 'auto,*,auto',
                                    automationText: 'note-summary-panel',
                                    padding: 12,
                                    maxHeight: Math.max(
                                      0,
                                      Math.min(
                                        noteBodyHeight.value * 0.5,
                                        noteBodyHeight.value - 72,
                                      ),
                                    ),
                                  },
                                  [
                                    summaryState.value.phase === 'running'
                                      ? h('StackLayout', { row: 0, orientation: 'horizontal' }, [
                                          h('ActivityIndicator', {
                                            busy: true,
                                            automationText: 'note-summary-progress',
                                          }),
                                          button(
                                            'Cancel summary',
                                            'note-summary-cancel',
                                            dismissSummary,
                                            true,
                                            'stop.fill',
                                          ),
                                        ])
                                      : null,
                                    summaryState.value.phase === 'unavailable' ||
                                    summaryState.value.phase === 'error' ||
                                    summaryState.value.text
                                      ? h(
                                          'ScrollView',
                                          {
                                            row: 1,
                                            automationText:
                                              summaryState.value.phase === 'unavailable' ||
                                              summaryState.value.phase === 'error'
                                                ? 'note-summary-reason'
                                                : 'note-summary-output',
                                            maxHeight: Math.max(0, noteBodyHeight.value * 0.25),
                                          },
                                          [
                                            summaryState.value.phase === 'unavailable' ||
                                            summaryState.value.phase === 'error'
                                              ? label(
                                                  summaryReason(
                                                    summaryState.value.reason,
                                                    summaryState.value.kind,
                                                  ),
                                                  'note-summary-status',
                                                )
                                              : h('Label', {
                                                  text: summaryState.value.text,
                                                  textWrap: true,
                                                  style: dynamicType,
                                                }),
                                          ],
                                        )
                                      : null,
                                    summaryState.value.phase !== 'running'
                                      ? h('StackLayout', { row: 2 }, [
                                          button(
                                            'Dismiss summary',
                                            'note-summary-dismiss',
                                            dismissSummary,
                                            true,
                                            'xmark',
                                          ),
                                        ])
                                      : null,
                                  ],
                                )
                              : null,
                            draftState.value || draftOpenError.value
                              ? h('StackLayout', [
                                  summaryState.value.phase === 'idle' ||
                                  draftState.value?.dirty ||
                                  draftState.value?.saving ||
                                  draftState.value?.error ||
                                  draftOpenError.value
                                    ? label(saveStatus, 'note-save-status')
                                    : null,
                                  (draftOpenError.value ?? draftState.value?.error) &&
                                  (!draft || draftState.value?.editable)
                                    ? button(
                                        'Retry save',
                                        'note-save-retry',
                                        () =>
                                          draft ? void draft.retry().catch(() => {}) : void read(),
                                        !draftState.value?.saving,
                                      )
                                    : null,
                                  draftState.value &&
                                  !draftState.value.editable &&
                                  draft?.reloadSaved
                                    ? button(
                                        'Keep draft and reload saved note',
                                        'note-reload-saved',
                                        () => void draft?.reloadSaved?.().catch(() => {}),
                                      )
                                    : null,
                                  ...(draftState.value?.recoveredLFBodies ?? []).map(
                                    (body, index) =>
                                      button(
                                        `Copy recovered draft ${index + 1}`,
                                        `note-copy-recovered-${index}`,
                                        () => void copyToClipboard(body),
                                      ),
                                  ),
                                  (draftOpenError.value ?? draftState.value?.error) &&
                                  draftState.value?.dirty &&
                                  draftState.value.currentLFBody.length > 0
                                    ? button('Copy retained text', 'note-copy-retained', () =>
                                        copyToClipboard(draftState.value?.currentLFBody ?? ''),
                                      )
                                    : null,
                                ])
                              : null,
                          ]),
                          h('TextView', {
                            row: 1,
                            text: text.value ?? '',
                            editable: Boolean(draft && draftState.value?.editable),
                            autocorrect: false,
                            autocapitalizationType: 'none',
                            automationText: 'note-source',
                            accessible: true,
                            accessibilityLabel: path.value,
                            style: dynamicType,
                            padding: 20,
                            onLoaded: (event: { object: { ios?: UITextView } }) => {
                              const view = event.object.ios
                              if (view) {
                                editor = view
                                view.smartQuotesType = 1
                                view.smartDashesType = 1
                                view.smartInsertDeleteType = 1
                              }
                            },
                            onTextChange: (event: {
                              value?: string
                              object?: { text?: string }
                            }) => {
                              const value = (event.value ?? event.object?.text ?? '').replace(
                                /\r\n?/g,
                                '\n',
                              )
                              if (!draft || !draftState.value?.editable) return
                              draft.change(value)
                              text.value = value
                            },
                          }),
                          navigation.agent && agentState.value.phase !== 'idle'
                            ? h(
                                'StackLayout',
                                {
                                  row: 1,
                                  verticalAlignment: 'bottom',
                                  horizontalAlignment: 'right',
                                  margin: 12,
                                  padding: 12,
                                  maxWidth: 340,
                                  key: 'note-agent-panel',
                                  onLoaded: agentSurface,
                                  automationText: 'note-agent-panel',
                                },
                                [
                                  h('StackLayout', { orientation: 'horizontal' }, [
                                    label('Ask AI · on-device', 'note-agent-title'),
                                    button(
                                      'Close',
                                      'note-agent-dismiss',
                                      () => navigation.agent?.dismiss(),
                                      true,
                                      'xmark',
                                    ),
                                  ]),
                                  label(
                                    agentState.value.mode === 'vault'
                                      ? 'Saved vault notes · read-only'
                                      : agentSelection.value
                                        ? 'Selected passage'
                                        : 'Full note',
                                    'note-agent-scope',
                                  ),
                                  agentState.value.phase === 'running'
                                    ? h('StackLayout', { orientation: 'horizontal' }, [
                                        h('ActivityIndicator', {
                                          busy: true,
                                          automationText: 'note-agent-progress',
                                        }),
                                        button(
                                          'Cancel',
                                          'note-agent-cancel',
                                          () => navigation.agent?.dismiss(),
                                          true,
                                          'stop.fill',
                                        ),
                                      ])
                                    : null,
                                  agentState.value.text
                                    ? h(
                                        'ScrollView',
                                        { maxHeight: 140, automationText: 'note-agent-output' },
                                        [label(agentState.value.text, 'note-agent-response')],
                                      )
                                    : null,
                                  agentState.value.sources?.length || agentState.value.incomplete
                                    ? h('ScrollView', { maxHeight: 120 }, [
                                        h('StackLayout', [
                                          ...(agentState.value.sources ?? []).map((source, index) =>
                                            label(
                                              'Source: ' + source,
                                              'note-agent-vault-source-' + index,
                                            ),
                                          ),
                                          agentState.value.incomplete
                                            ? label('Partial results', 'note-agent-incomplete')
                                            : null,
                                        ]),
                                      ])
                                    : null,
                                  agentState.value.source
                                    ? label(
                                        `Source: ${agentState.value.source}`,
                                        'note-agent-source',
                                      )
                                    : null,
                                  agentState.value.phase === 'review' &&
                                  agentState.value.original !== undefined
                                    ? h(
                                        'ScrollView',
                                        { maxHeight: 220, automationText: 'note-agent-proposal' },
                                        [
                                          h('StackLayout', [
                                            label('Original', 'note-agent-original-title'),
                                            label(agentState.value.original, 'note-agent-original'),
                                            label('Replacement', 'note-agent-replacement-title'),
                                            label(
                                              agentState.value.replacement ?? '',
                                              'note-agent-replacement',
                                            ),
                                          ]),
                                        ],
                                      )
                                    : null,
                                  agentState.value.phase === 'ready' ||
                                  (agentState.value.phase === 'complete' && agentState.value.source)
                                    ? h('StackLayout', [
                                        h('TextField', {
                                          text: agentQuestion.value,
                                          automationText: 'note-agent-question',
                                          accessibilityLabel: 'Ask a question',
                                          hint: agentSelection.value
                                            ? 'Ask about this passage'
                                            : 'Ask about this note or vault',
                                          onTextChange: (event: {
                                            value?: string
                                            object?: { text?: string }
                                          }) => {
                                            agentQuestion.value =
                                              event.value ?? event.object?.text ?? ''
                                          },
                                          style: { ...dynamicType, minHeight: 44 },
                                        }),
                                        h(
                                          'FlexboxLayout',
                                          {
                                            flexWrap: 'wrap',
                                            justifyContent: 'space-between',
                                            width: 310,
                                          },
                                          [
                                            button(
                                              'Ask',
                                              'note-agent-ask',
                                              askAgent,
                                              agentQuestion.value.trim().length > 0,
                                            ),
                                            agentSelection.value
                                              ? null
                                              : button(
                                                  'Ask vault',
                                                  'note-agent-ask-vault',
                                                  () => {
                                                    void navigation.agent?.askAboutVault(
                                                      agentQuestion.value,
                                                      props.browser,
                                                    )
                                                    agentQuestion.value = ''
                                                  },
                                                  agentQuestion.value.trim().length > 0,
                                                ),
                                            button('Summarise', 'note-agent-summarise', () =>
                                              navigation.agent?.ask(
                                                agentSelection.value
                                                  ? 'Summarise this selected passage.'
                                                  : 'Summarise this note.',
                                              ),
                                            ),
                                            button('Explain', 'note-agent-explain', () => {
                                              navigation.agent?.ask(
                                                agentSelection.value
                                                  ? 'Explain this selected passage.'
                                                  : 'Explain this note.',
                                              )
                                            }),
                                            button('Improve', 'note-agent-improve', () =>
                                              navigation.agent?.improve(),
                                            ),
                                          ],
                                        ),
                                      ])
                                    : null,
                                  agentState.value.phase === 'review'
                                    ? button(
                                        'Approve edit',
                                        'note-agent-approve',
                                        () => void navigation.agent?.approve(),
                                      )
                                    : null,
                                ],
                              )
                            : null,
                          navigation.agent && agentState.value.phase === 'idle'
                            ? h(
                                'StackLayout',
                                {
                                  row: 1,
                                  verticalAlignment: 'bottom',
                                  horizontalAlignment: 'right',
                                  margin: 12,
                                  key: 'note-agent-launcher',
                                  onLoaded: agentSurface,
                                },
                                [
                                  button(
                                    'Ask AI',
                                    'note-agent-open',
                                    () => openAgent(),
                                    eligible.value && Boolean(draft),
                                    'sparkles',
                                  ),
                                ],
                              )
                            : null,
                        ]),
                ],
              ),
            ]),
          ],
        )
      }
    },
  })

  const CreateNoteView = defineComponent({
    name: 'HoliCreateNote',
    props: {
      ...vaultProps,
      folder: { type: String, default: null },
      onCreated: { type: Function as PropType<(path: VaultRelPath) => void>, required: true },
    },
    setup(props) {
      const nav = pageNavigation()
      const vault = { browser: props.browser, remote: props.remote }
      const noteName = ref('')
      const error = ref('')
      const createdPath = ref<VaultRelPath | null>(null)
      const creating = ref(false)
      let active = false
      const {
        keyboardInset,
        layoutKeyboardViewport,
        startObservingKeyboard,
        stopObservingKeyboard,
      } = useNoteFormViewport()
      onUnmounted(() => {
        active = false
      })
      const submit = async () => {
        if (!active || creating.value || createdPath.value) return
        creating.value = true
        error.value = ''
        try {
          const path = await props.browser.createNote(
            props.folder === null ? null : vaultRelPath(props.folder),
            noteName.value,
          )
          createdPath.value = path
          noteName.value = ''
          error.value = ''
          props.onCreated(path)
          if (active) openCreated()
        } catch (reason) {
          if (!createdPath.value)
            error.value = reason instanceof Error ? reason.message : 'Note could not be created.'
        } finally {
          creating.value = false
        }
      }
      const openCreated = () => {
        const path = createdPath.value
        if (!active || !path) return
        nav.run((frame) => {
          const entry = frame.currentEntry
          const visible = entry.backstackVisible
          entry.backstackVisible = false
          try {
            $navigateTo(NoteView, {
              frame,
              props: { ...vault, path, onRelocated: props.onCreated },
            })
          } catch (reason) {
            entry.backstackVisible = visible
            throw reason
          }
        })
      }
      return () =>
        h(
          'Page',
          {
            automationText: 'notes-create-note',
            style: dynamicType,
            enableSwipeBackNavigation: !creating.value,
            onNavigatedTo: () => {
              active = true
              startObservingKeyboard()
            },
            onNavigatedFrom: () => {
              active = false
              stopObservingKeyboard()
            },
            onUnloaded: () => {
              active = false
              stopObservingKeyboard()
            },
          },
          [
            nav.header(
              'New note',
              true,
              props.remote.split('/').at(-1) ?? props.remote,
              !creating.value,
            ),
            h(
              'GridLayout',
              {
                paddingBottom: keyboardInset.value,
                onLoaded: layoutKeyboardViewport,
                onLayoutChanged: layoutKeyboardViewport,
              },
              [
                h('ScrollView', [
                  h('StackLayout', { padding: 20 }, [
                    createdPath.value
                      ? h('StackLayout', [
                          label(
                            `Created ${createdPath.value} on this device.`,
                            'notes-created-status',
                          ),
                          button('Open created note', 'notes-created-open', openCreated),
                        ])
                      : h('StackLayout', [
                          label('Note name', 'notes-new-note-label'),
                          h('TextField', {
                            text: noteName.value,
                            hint: 'Note name',
                            automationText: 'notes-new-note-name',
                            accessibilityLabel: 'Note name',
                            autocorrect: false,
                            autocapitalizationType: 'none',
                            returnKeyType: 'done',
                            isEnabled: !creating.value,
                            style: { ...dynamicType, minHeight: 44 },
                            onReturnPress: submit,
                            onTextChange: (event: {
                              value?: string
                              object?: { text?: string }
                            }) => {
                              noteName.value = event.value ?? event.object?.text ?? ''
                            },
                          }),
                          error.value ? label(error.value, 'notes-new-note-error') : null,
                          button('Create', 'notes-new-note-create', submit, !creating.value),
                          button(
                            'Cancel',
                            'notes-new-note-cancel',
                            () => {
                              if (creating.value) return
                              nav.run((frame) => frame.goBack())
                            },
                            !creating.value,
                          ),
                        ]),
                    nav.recovery(),
                  ]),
                ]),
              ],
            ),
          ],
        )
    },
  })

  const NotesView = defineComponent({
    name: 'HoliNotesBrowser',
    props: {
      ...vaultProps,
      folder: { type: String, default: null },
      collection: { type: String as PropType<Collection>, default: null },
    },
    setup(props) {
      const nav = pageNavigation()
      const rows = ref<Row[]>([])
      const loading = ref(true)
      const error = ref(false)
      const ready = ref(false)
      const root = props.folder === null && props.collection === null
      const vault = { browser: props.browser, remote: props.remote }
      let initialized = false
      let active = false
      let generation = 0
      let returnFocus: string | undefined
      let notesPage: Page | undefined
      let folderList: NativeListView | undefined
      let searchList: NativeListView | undefined
      let relocatedReturn = false
      const searchState = ref<NotesSearchState>({
        query: '',
        phase: 'browsing',
        paths: [],
        unreadableCount: 0,
      })
      const search = createNotesSearch(props.browser, (state) => {
        searchState.value = state
      })
      const searchRows = computed(() =>
        searchState.value.paths.map((path) => ({ path, kind: 'note' as const })),
      )

      const refresh = async () => {
        if (!active) return
        const request = ++generation
        initialized = true
        loading.value = true
        error.value = false
        try {
          if (props.collection) {
            const collection = props.collection
            const result = await props.browser.library()
            if (result.metadataError) throw new Error(result.metadataError)
            if (request !== generation) return
            const paths = result[collection]
            if (
              paths.length !== rows.value.length ||
              paths.some((path, index) => path !== rows.value[index]?.path)
            )
              rows.value = paths.map((path) => ({ path, kind: 'note' }))
          } else {
            const result = await props.browser.folder(
              props.folder === null ? null : vaultRelPath(props.folder),
            )
            if (request === generation)
              rows.value = [
                ...result.folders.map((path) => ({ path, kind: 'folder' as const })),
                ...result.notes.map((path) => ({ path, kind: 'note' as const })),
              ]
          }
          if (request === generation) ready.value = true
        } catch {
          if (request === generation) error.value = true
        } finally {
          if (request === generation) loading.value = false
        }
      }
      const leave = () => {
        active = false
        generation++
        if (loading.value) initialized = false
        void search.setActive(false)
      }
      onUnmounted(() => {
        leave()
        search.dispose()
      })
      const created = (path: VaultRelPath) => {
        initialized = false
        relocatedReturn = true
        returnFocus = `note-${path}`
        if (active) void refresh()
      }
      let searchInvalidated = false
      const invalidate = () => {
        initialized = false
        searchInvalidated = true
        if (active) {
          void refresh()
          searchInvalidated = false
          void search.retry()
        }
      }
      const listeners = mutations.get(props.browser) ?? new Set<() => void>()
      mutations.set(props.browser, listeners)
      listeners.add(invalidate)
      onUnmounted(() => listeners.delete(invalidate))
      const dismissSearchKeyboard = () => {
        notesPage?.ios?.view?.endEditing(true)
      }
      const open = (item: Row, result = false) => {
        if (!active || loading.value) return
        dismissSearchKeyboard()
        nav.run((frame) => {
          returnFocus = result ? `notes-search-result-${item.path}` : `${item.kind}-${item.path}`
          if (item.kind === 'folder')
            $navigateTo(NotesView, { frame, props: { ...vault, folder: item.path } })
          else
            $navigateTo(NoteView, {
              frame,
              props: {
                ...vault,
                path: item.path,
                onRelocated: (path: VaultRelPath) => {
                  relocatedReturn = true
                  returnFocus = result ? `notes-search-result-${path}` : `note-${path}`
                },
              },
            })
        })
      }
      const openCollection = (collection: Collection) => {
        if (!active) return
        nav.run((frame) => {
          returnFocus = `notes-${collection}`
          $navigateTo(NotesView, { frame, props: { ...vault, collection } })
        })
      }
      const title = props.collection
        ? collectionTitle[props.collection]
        : root
          ? 'Notes'
          : name(props.folder)
      const searchMode = () => searchState.value.query.trim().length > 0
      const itemLoading = (event: ItemEventData) => {
        const contentView = event.ios.contentView as UIView
        const current = event.view.nativeViewProtected
        for (let index = contentView.subviews.count - 1; index >= 0; index--) {
          const subview = contentView.subviews.objectAtIndex(index)
          if (subview !== current) subview.removeFromSuperview()
        }
      }
      return () => {
        const searching = searchMode()
        const state = searchState.value
        return h(
          'Page',
          {
            automationText: 'notes-browser',
            style: dynamicType,
            onNavigatedTo: async (event: EventData) => {
              active = true
              notesPage = event.object as Page
              await search.setActive(true)
              if (searchInvalidated) {
                searchInvalidated = false
                await search.retry()
              }
              const target = returnFocus
              returnFocus = undefined
              const pending = !initialized || props.collection ? refresh() : undefined
              const request = generation
              await pending
              if (target && active && request === generation && relocatedReturn) {
                relocatedReturn = false
                await nextTick()
                if (!active || request !== generation) return
                const view = (notesPage.ios as UIViewController).view
                view.layoutIfNeeded()
                if (!accessibleView(view, target)) {
                  const candidates = searchMode() ? searchRows.value : rows.value
                  const index = candidates.findIndex(
                    (item) =>
                      target ===
                      (searchMode()
                        ? `notes-search-result-${item.path}`
                        : `${item.kind}-${item.path}`),
                  )
                  const list = (searchMode() ? searchList : folderList)?.nativeViewProtected as
                    UITableView | undefined
                  if (index >= 0 && list) {
                    list.scrollToRowAtIndexPathAtScrollPositionAnimated(
                      NSIndexPath.indexPathForRowInSection(index, 0),
                      0,
                      false,
                    )
                    list.layoutIfNeeded()
                  }
                }
              }
              if (target && active && request === generation)
                restorePageFocus(
                  event.object as Page,
                  target,
                  error.value
                    ? 'notes-retry'
                    : searchMode()
                      ? searchState.value.phase === 'error'
                        ? 'notes-search-retry'
                        : 'notes-search'
                      : 'notes-refresh',
                )
            },
            onNavigatedFrom: leave,
          },
          [
            nav.header(
              title,
              !root,
              root ? (props.remote.split('/').at(-1) ?? props.remote) : 'Vaults',
            ),
            h('GridLayout', { rows: 'auto,auto,*' }, [
              h('TextField', {
                row: 0,
                text: state.query,
                hint: 'Search notes',
                automationText: 'notes-search',
                accessibilityRole: 'search',
                accessibilityLabel: 'Search notes',
                returnKeyType: 'search',
                autocorrect: false,
                autocapitalizationType: 'none',
                style: { ...dynamicType, minHeight: 44 },
                onTextChange: (event: { value?: string; object?: { text?: string } }) =>
                  void search.setQuery(event.value ?? event.object?.text ?? ''),
              }),
              h('StackLayout', { row: 1 }, [nav.recovery()]),
              h('GridLayout', { row: 2, rows: '*' }, [
                h(
                  'GridLayout',
                  {
                    rows: 'auto,*',
                    visibility: searching ? 'visible' : 'collapse',
                  },
                  [
                    h('StackLayout', { row: 0 }, [
                      button('Clear search', 'notes-search-clear', () => void search.setQuery('')),
                      state.phase === 'loading' ? spinner('notes-search-loading') : null,
                      state.phase === 'error'
                        ? h('StackLayout', [
                            label('Search could not be completed.', 'notes-search-error'),
                            button(
                              'Retry search',
                              'notes-search-retry',
                              () => void search.retry(),
                              true,
                            ),
                          ])
                        : null,
                      state.phase === 'incomplete'
                        ? h('StackLayout', [
                            label(
                              `${state.unreadableCount} notes could not be read. Results may be incomplete.`,
                              'notes-search-incomplete',
                            ),
                            button(
                              'Retry search',
                              'notes-search-retry',
                              () => void search.retry(),
                              true,
                            ),
                          ])
                        : null,
                      state.phase === 'ready' && state.paths.length === 0
                        ? label('No matching notes.', 'notes-search-empty')
                        : null,
                    ]),
                    h(
                      ListView,
                      {
                        row: 1,
                        items: searchRows.value,
                        visibility: searchRows.value.length ? 'visible' : 'collapse',
                        automationText: 'notes-search-list',
                        onLoaded: (event: EventData) => {
                          searchList = event.object as NativeListView
                        },
                        onItemLoading: itemLoading,
                      },
                      {
                        default: ({ item }: { item: Row }) =>
                          h('Button', {
                            text: item.path,
                            textWrap: true,
                            automationText: `notes-search-result-${item.path}`,
                            accessibilityLabel: `Open note ${item.path}`,
                            onTap: () => open(item, true),
                            style: dynamicType,
                            padding: 16,
                          }),
                      },
                    ),
                  ],
                ),
                h(
                  'GridLayout',
                  {
                    rows: 'auto,*',
                    visibility: searching ? 'collapse' : 'visible',
                  },
                  [
                    h('StackLayout', { row: 0 }, [
                      root ? label(props.remote, 'notes-vault-identity') : null,
                      !props.collection
                        ? button(
                            'New note',
                            'notes-new-note',
                            () => {
                              dismissSearchKeyboard()
                              nav.run((frame) =>
                                $navigateTo(CreateNoteView, {
                                  frame,
                                  props: { ...vault, folder: props.folder, onCreated: created },
                                }),
                              )
                            },
                            !loading.value,
                          )
                        : null,
                      root
                        ? h('StackLayout', [
                            button('Recents', 'notes-recents', () => openCollection('recents')),
                            button('Favourites', 'notes-favourites', () =>
                              openCollection('favourites'),
                            ),
                          ])
                        : null,
                      error.value
                        ? label(
                            props.collection
                              ? `Could not load ${title.toLowerCase()}.`
                              : 'This folder could not be loaded.',
                            'notes-error',
                          )
                        : null,
                      button(
                        error.value ? 'Retry' : 'Refresh',
                        error.value ? 'notes-retry' : 'notes-refresh',
                        () => void refresh(),
                        !loading.value,
                      ),
                    ]),
                    h('GridLayout', { row: 1 }, [
                      h(
                        ListView,
                        {
                          items: rows.value,
                          visibility: rows.value.length ? 'visible' : 'collapse',
                          automationText: props.collection
                            ? 'notes-library-list'
                            : 'notes-folder-list',
                          onLoaded: (event: EventData) => {
                            folderList = event.object as NativeListView
                          },
                          onItemLoading: itemLoading,
                        },
                        {
                          default: ({ item }: { item: Row }) =>
                            h('Button', {
                              text: props.collection ? item.path : name(item.path),
                              textWrap: true,
                              automationText: `${item.kind}-${item.path}`,
                              accessibilityLabel:
                                item.kind === 'folder'
                                  ? `Open folder ${item.path}`
                                  : `Open note ${item.path}`,
                              onTap: () => open(item),
                              style: dynamicType,
                              padding: 16,
                            }),
                        },
                      ),
                      !ready.value && loading.value ? spinner() : null,
                      !error.value && ready.value && rows.value.length === 0
                        ? label(
                            props.collection === 'recents'
                              ? 'No recent notes yet.'
                              : props.collection === 'favourites'
                                ? 'No favourite notes yet.'
                                : 'This folder has no notes or folders.',
                            'notes-empty',
                          )
                        : null,
                    ]),
                  ],
                ),
              ]),
            ]),
          ],
        )
      }
    },
  })
  return NotesView
}
