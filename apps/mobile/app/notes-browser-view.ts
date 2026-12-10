import { $navigateTo, defineComponent, h, onUnmounted, ref } from 'nativescript-vue'
import { vaultRelPath } from '@holi/shared'
import { createCancellation } from './device-auth'
import type { NotesBrowser } from './notes-browser'

export function createNotesBrowserView() {
  const name = (path: string) => path.split('/').at(-1) ?? path
  const header = (title: string, remote: string, onSettings: () => void) =>
    h('ActionBar', { title: `${title} · ${remote}` }, [
      h('ActionItem', { text: 'Settings', automationText: 'mobile-settings', onTap: onSettings }),
    ])
  const NoteView = defineComponent({
    props: {
      browser: { type: Object, required: true },
      path: { type: String, required: true },
      remote: { type: String, required: true },
      settings: { type: Function, required: true },
    },
    setup(props: { browser: NotesBrowser; path: string; remote: string; settings: () => void }) {
      const text = ref<string | null>(null)
      const loading = ref(true)
      const error = ref(false)
      let active = false
      let generation = 0
      let controller: ReturnType<typeof createCancellation> | undefined
      const read = async () => {
        const request = ++generation
        controller?.abort()
        controller = createCancellation()
        loading.value = true
        error.value = false
        try {
          const note = await props.browser.note(vaultRelPath(props.path), controller.signal)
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
        controller?.abort()
        loading.value = false
      }
      onUnmounted(leave)
      return () =>
        h(
          'Page',
          {
            automationText: 'note-page',
            onNavigatedTo: () => {
              active = true
              if (text.value === null && !error.value) void read()
            },
            onNavigatedFrom: leave,
          },
          [
            header(name(props.path), props.remote, props.settings),
            loading.value
              ? h('ActivityIndicator', { busy: true, automationText: 'notes-loading' })
              : error.value
                ? h('StackLayout', [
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
                    padding: 20,
                  }),
          ],
        )
    },
  })
  const FolderView = defineComponent({
    props: {
      browser: { type: Object, required: true },
      folder: { type: String, default: null },
      remote: { type: String, required: true },
      settings: { type: Function, required: true },
    },
    setup(props: {
      browser: NotesBrowser
      folder: string | null
      remote: string
      settings: () => void
    }) {
      const rows = ref<{ path: string; kind: string }[]>([])
      const loading = ref(true)
      const error = ref(false)
      let active = false
      let initialized = false
      let generation = 0
      const refresh = async () => {
        const request = ++generation
        loading.value = true
        error.value = false
        initialized = true
        try {
          const result = await props.browser.folder(
            props.folder === null ? null : vaultRelPath(props.folder),
          )
          if (active && request === generation)
            rows.value = [
              ...result.folders.map((path) => ({ path, kind: 'folder' })),
              ...result.notes.map((path) => ({ path, kind: 'note' })),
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
      const open = (item: { path: string; kind: string }) => {
        if (!active || loading.value) return
        active = false
        if (item.kind === 'folder')
          $navigateTo(FolderView, {
            props: {
              browser: props.browser,
              folder: item.path,
              remote: props.remote,
              settings: props.settings,
            },
          })
        else
          $navigateTo(NoteView, {
            props: {
              browser: props.browser,
              path: item.path,
              remote: props.remote,
              settings: props.settings,
            },
          })
      }
      return () =>
        h(
          'Page',
          {
            automationText: 'notes-browser',
            onNavigatedTo: () => {
              active = true
              if (!initialized) void refresh()
            },
            onNavigatedFrom: leave,
          },
          [
            header(
              props.folder === null ? 'Notes' : name(props.folder),
              props.remote,
              props.settings,
            ),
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
                        'ListView',
                        {
                          row: 1,
                          items: rows.value,
                          automationText: 'notes-folder-list',
                          onItemTap: ({ item }: { item: { path: string; kind: string } }) =>
                            open(item),
                        },
                        {
                          default: ({ item }: { item: { path: string; kind: string } }) =>
                            h('Label', {
                              text: name(item.path),
                              automationText: `${item.kind}-${item.path}`,
                              padding: 16,
                            }),
                        },
                      ),
            ]),
          ],
        )
    },
  })
  return FolderView
}
