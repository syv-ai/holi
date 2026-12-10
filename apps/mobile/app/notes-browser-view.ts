import {
  $navigateBack,
  $navigateTo,
  ActionBar,
  ListView,
  defineComponent,
  h,
  onUnmounted,
  ref,
  type PropType,
} from 'nativescript-vue'
import { vaultRelPath, type VaultRelPath } from '@holi/shared/mobile-path-safety'
import type { NotesBrowser } from './notes-browser'

type Row = { path: VaultRelPath; kind: 'folder' | 'note' }
const name = (path: string) => path.split('/').at(-1) ?? path
const back = () => void $navigateBack()
const navigation = (title: string) =>
  h(ActionBar, { title }, [
    h('NavigationButton', { text: 'Back', automationText: 'notes-back', onTap: back }),
  ])

export function createNotesBrowserView() {
  const NoteView = defineComponent({
    name: 'HoliNoteSource',
    props: {
      browser: { type: Object as PropType<NotesBrowser>, required: true },
      path: { type: String, required: true },
    },
    setup(props) {
      const text = ref<string | null>(null)
      const loading = ref(true)
      const error = ref(false)
      let active = false
      let generation = 0
      const read = async () => {
        const request = ++generation
        loading.value = true
        error.value = false
        try {
          const note = await props.browser.note(vaultRelPath(props.path))
          if (active && request === generation) text.value = note.text
        } catch {
          if (active && request === generation) error.value = true
        } finally {
          if (active && request === generation) loading.value = false
        }
      }
      const leave = () => {
        active = false
        generation++
        loading.value = false
      }
      onUnmounted(leave)
      return () =>
        h(
          'Page',
          {
            automationText: 'note-page',
            style: { iosAccessibilityAdjustsFontSize: true },
            onNavigatedTo: () => {
              active = true
              if (text.value === null && !error.value) void read()
            },
            onNavigatedFrom: leave,
          },
          [
            navigation(name(props.path)),
            loading.value
              ? h('ActivityIndicator', { busy: true, automationText: 'notes-loading' })
              : error.value
                ? h('StackLayout', { padding: 20 }, [
                    h('Label', {
                      text: 'This note could not be read.',
                      automationText: 'notes-error',
                    }),
                    h('Button', {
                      text: 'Retry',
                      automationText: 'notes-retry',
                      onTap: () => void read(),
                    }),
                  ])
                : h('TextView', {
                    text: text.value ?? '',
                    editable: false,
                    automationText: 'note-source',
                    accessible: true,
                    accessibilityLabel: props.path,
                    padding: 20,
                  }),
          ],
        )
    },
  })
  const FolderView = defineComponent({
    name: 'HoliNotesBrowser',
    props: {
      browser: { type: Object as PropType<NotesBrowser>, required: true },
      folder: { type: String, default: null },
    },
    setup(props) {
      const rows = ref<Row[]>([])
      const loading = ref(true)
      const error = ref(false)
      let initialized = false
      let active = false
      let generation = 0
      const refresh = async () => {
        const request = ++generation
        initialized = true
        loading.value = true
        error.value = false
        try {
          const result = await props.browser.folder(
            props.folder === null ? null : vaultRelPath(props.folder),
          )
          if (active && request === generation)
            rows.value = [
              ...result.folders.map((path) => ({ path, kind: 'folder' as const })),
              ...result.notes.map((path) => ({ path, kind: 'note' as const })),
            ]
        } catch {
          if (active && request === generation) error.value = true
        } finally {
          if (active && request === generation) loading.value = false
        }
      }
      const leave = () => {
        active = false
        generation++
        if (loading.value) initialized = false
        loading.value = false
      }
      onUnmounted(leave)
      const open = (item: Row) => {
        if (!active || loading.value) return
        active = false
        try {
          if (item.kind === 'folder')
            $navigateTo(FolderView, { props: { browser: props.browser, folder: item.path } })
          else $navigateTo(NoteView, { props: { browser: props.browser, path: item.path } })
        } catch {
          active = true
          error.value = true
        }
      }
      return () =>
        h(
          'Page',
          {
            automationText: 'notes-browser',
            style: { iosAccessibilityAdjustsFontSize: true },
            onNavigatedTo: () => {
              active = true
              if (!initialized) void refresh()
            },
            onNavigatedFrom: leave,
          },
          [
            navigation(props.folder === null ? 'Vault' : name(props.folder)),
            h('GridLayout', { rows: 'auto,*' }, [
              h('Button', {
                row: 0,
                text: error.value ? 'Retry' : 'Refresh',
                automationText: error.value ? 'notes-retry' : 'notes-refresh',
                isEnabled: !loading.value,
                onTap: () => void refresh(),
              }),
              loading.value
                ? h('ActivityIndicator', { row: 1, busy: true, automationText: 'notes-loading' })
                : error.value
                  ? h('Label', {
                      row: 1,
                      text: 'This folder could not be loaded.',
                      automationText: 'notes-error',
                    })
                  : rows.value.length === 0
                    ? h('Label', {
                        row: 1,
                        text: 'This folder has no notes or folders.',
                        automationText: 'notes-empty',
                      })
                    : h(
                        ListView,
                        {
                          row: 1,
                          items: rows.value,
                          automationText: 'notes-folder-list',
                          onItemTap: ({ item }: { item: Row }) => open(item),
                        },
                        {
                          default: ({ item }: { item: Row }) =>
                            h('StackLayout', [
                              h('Label', {
                                text: name(item.path),
                                textWrap: true,
                                automationText: `${item.kind}-${item.path}`,
                                accessible: true,
                                accessibilityRole: 'button',
                                padding: 16,
                              }),
                            ]),
                        },
                      ),
            ]),
          ],
        )
    },
  })
  return FolderView
}
