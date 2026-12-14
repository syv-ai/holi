import {
  AccessibilityRole,
  AccessibilityState,
  type EventData,
  type Frame,
  type ItemEventData,
  type Page,
  type View,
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
import type { NoteDraftHandle, NoteDraftState } from './note-drafts'
import type { NotesBrowser } from './notes-browser'
import { createNotesSearch, type NotesSearchState } from './notes-search'

type Row = { path: VaultRelPath; kind: 'folder' | 'note' }
type Collection = 'recents' | 'favourites'
type Navigation = {
  navigate: (start: (frame: Frame) => void) => void
  showVaults: () => void
  showSettings: () => void
  failed: () => boolean
  retry: () => void
}

const dynamicType = { iosAccessibilityAdjustsFontSize: true }
const name = (path: string) => path.split('/').at(-1) ?? path
const collectionTitle = { recents: 'Recents', favourites: 'Favourites' }
const button = (text: string, id: string, onTap: () => void, isEnabled = true) =>
  h('Button', {
    text,
    automationText: id,
    onTap,
    isEnabled,
    ...(id === 'note-favourite'
      ? { accessible: true, accessibilityRole: AccessibilityRole.Button }
      : {}),
    accessibilityState:
      id === 'note-favourite'
        ? isEnabled
          ? AccessibilityState.Unchecked
          : AccessibilityState.Disabled
        : isEnabled
          ? undefined
          : AccessibilityState.Disabled,
    style: { ...dynamicType, minHeight: 44 },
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

  const NoteView = defineComponent({
    name: 'HoliNoteSource',
    props: { ...vaultProps, path: { type: String, required: true } },
    setup(props) {
      const nav = pageNavigation()
      const path = vaultRelPath(props.path)
      const text = ref<string | null>(null)
      const draftState = ref<NoteDraftState | null>(null)
      const draftOpenError = ref<string | null>(null)
      let draft: NoteDraftHandle | undefined
      let unsubscribeDraft: (() => void) | undefined
      const loading = ref(true)
      const contentError = ref(false)
      const metadataLoading = ref(false)
      const metadataLoadError = ref(false)
      const recentError = ref(false)
      const favourite = ref<boolean | null>(null)
      const failedFavourite = ref<boolean | null>(null)
      let active = false
      let controller: ReturnType<typeof createCancellation> | undefined

      const read = async () => {
        if (!active || controller) return
        const request = (controller = createCancellation())
        const initial = text.value === null
        if (initial) {
          loading.value = true
          contentError.value = false
        } else metadataLoading.value = true
        try {
          const note = await props.browser.note(path, request.signal)
          if (controller !== request) return
          if (initial) text.value = note.text
          if (note.draft) {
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
        active = false
        controller?.abort()
        controller = undefined
        metadataLoading.value = false
      }
      onUnmounted(() => {
        leave()
        unsubscribeDraft?.()
        unsubscribeDraft = undefined
      })

      const setFavourite = (desired: boolean) => {
        if (!active || metadataLoading.value) return
        try {
          const outcome = props.browser.setFavourite(path, desired)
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
            onNavigatedTo: () => {
              active = true
              if (text.value === null && !contentError.value) void read()
            },
            onNavigatedFrom: leave,
            onUnloaded: leave,
          },
          [
            nav.header(name(path), true, 'Vaults'),
            h('GridLayout', { rows: 'auto,*' }, [
              h('StackLayout', { row: 0 }, [
                nav.recovery(),
                text.value === null
                  ? null
                  : button(
                      favourite.value === null
                        ? 'Favourite unavailable'
                        : favourite.value
                          ? 'Remove favourite'
                          : 'Add favourite',
                      'note-favourite',
                      () => {
                        if (favourite.value !== null) setFavourite(!favourite.value)
                      },
                      favourite.value !== null && !metadataLoading.value,
                    ),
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
                            !metadataLoading.value,
                          )
                        : null,
                    ])
                  : null,
              ]),
              h('GridLayout', { row: 1 }, [
                loading.value
                  ? spinner()
                  : contentError.value
                    ? h('StackLayout', [
                        label('This note could not be read.', 'notes-error'),
                        button('Retry', 'notes-retry', () => void read()),
                      ])
                    : h('GridLayout', { rows: 'auto,*' }, [
                        draftState.value || draftOpenError.value
                          ? h('StackLayout', { row: 0 }, [
                              label(saveStatus, 'note-save-status'),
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
                              draftState.value && !draftState.value.editable && draft?.reloadSaved
                                ? button(
                                    'Keep draft and reload saved note',
                                    'note-reload-saved',
                                    () => void draft?.reloadSaved?.().catch(() => {}),
                                  )
                                : null,
                              ...(draftState.value?.recoveredLFBodies ?? []).map((body, index) =>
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
                        h('TextView', {
                          row: 1,
                          text: text.value ?? '',
                          editable: Boolean(draft && draftState.value?.editable),
                          autocorrect: false,
                          autocapitalizationType: 'none',
                          automationText: 'note-source',
                          accessible: true,
                          accessibilityLabel: props.path,
                          style: dynamicType,
                          padding: 20,
                          onLoaded: (event: { object: { ios?: UITextView } }) => {
                            const view = event.object.ios
                            if (view) {
                              view.smartQuotesType = 1
                              view.smartDashesType = 1
                              view.smartInsertDeleteType = 1
                            }
                          },
                          onTextChange: (event: { value?: string; object?: { text?: string } }) => {
                            const value = (event.value ?? event.object?.text ?? '').replace(
                              /\r\n?/g,
                              '\n',
                            )
                            if (!draft || !draftState.value?.editable) return
                            draft.change(value)
                            text.value = value
                          },
                        }),
                      ]),
              ]),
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
      let keyboardView: UIView | undefined
      const keyboardObservers: NSObjectProtocol[] = []
      let keyboardFrame: CGRect | undefined
      const keyboardInset = ref(0)
      const stopObservingKeyboard = () => {
        keyboardObservers.forEach((observer) =>
          NSNotificationCenter.defaultCenter.removeObserver(observer),
        )
        keyboardObservers.length = 0
        keyboardFrame = undefined
        keyboardInset.value = 0
        keyboardView = undefined
      }
      const updateKeyboardInset = (frame?: CGRect) => {
        const nativeView = keyboardView
        const window = nativeView?.window
        keyboardFrame = frame
        if (!nativeView || !window || !frame) {
          keyboardInset.value = 0
          return
        }
        const screenRect = window.convertRectFromCoordinateSpace(
          frame,
          window.screen.coordinateSpace,
        )
        const keyboardRect = nativeView.convertRectFromView(screenRect, window)
        const visible = CGRectIntersection(nativeView.bounds, keyboardRect)
        const docked =
          CGRectGetMinX(visible) <= CGRectGetMinX(nativeView.bounds) + 1 &&
          CGRectGetMaxX(visible) >= CGRectGetMaxX(nativeView.bounds) - 1 &&
          CGRectGetMaxY(visible) >= CGRectGetMaxY(nativeView.bounds) - 1
        keyboardInset.value = docked ? Math.max(0, CGRectGetHeight(visible)) : 0
      }
      const layoutKeyboardViewport = (event: EventData) => {
        keyboardView = (event.object as View).nativeViewProtected as UIView
        updateKeyboardInset(keyboardFrame)
      }
      const startObservingKeyboard = () => {
        active = true
        if (keyboardObservers.length) return
        keyboardObservers.push(
          NSNotificationCenter.defaultCenter.addObserverForNameObjectQueueUsingBlock(
            UIKeyboardWillChangeFrameNotification,
            null,
            null,
            (notification) => {
              const frame = notification.userInfo?.objectForKey(UIKeyboardFrameEndUserInfoKey)
              updateKeyboardInset(frame?.CGRectValue)
            },
          ),
        )
        keyboardObservers.push(
          NSNotificationCenter.defaultCenter.addObserverForNameObjectQueueUsingBlock(
            UIKeyboardWillHideNotification,
            null,
            null,
            () => updateKeyboardInset(),
          ),
        )
        updateKeyboardInset(keyboardFrame)
      }
      onUnmounted(() => {
        active = false
        stopObservingKeyboard()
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
            $navigateTo(NoteView, { frame, props: { ...vault, path } })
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
            onNavigatedTo: startObservingKeyboard,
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
        returnFocus = `note-${path}`
        if (active) void refresh()
      }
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
          else $navigateTo(NoteView, { frame, props: { ...vault, path: item.path } })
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
              void search.setActive(true)
              const target = returnFocus
              returnFocus = undefined
              const pending = !initialized || props.collection ? refresh() : undefined
              const request = generation
              await pending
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
