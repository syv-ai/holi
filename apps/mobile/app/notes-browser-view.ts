import { defineComponent, h, ref, type PropType } from 'nativescript-vue'
import type { NotesBrowser } from './notes-browser'
import type { VaultRelPath } from '@holi/shared'

export function createNotesBrowserView() {
  return defineComponent({
    name: 'HoliNotesBrowser',
    props: { browser: { type: Object as PropType<NotesBrowser>, required: true } },
    setup(props: { browser: NotesBrowser }) {
      const loading = ref(true)
      const error = ref(false)
      const folders = ref<VaultRelPath[]>([])
      const notes = ref<VaultRelPath[]>([])
      const selectedNote = ref<{ path: VaultRelPath; text: string } | null>(null)
      const foldersStack = ref<(VaultRelPath | null)[]>([null])
      const currentFolder = ref<VaultRelPath | null>(null)
      let generation = 0
      const refresh = async () => {
        const request = ++generation
        loading.value = true
        error.value = false
        try {
          const result = await props.browser.folder(currentFolder.value)
          if (request !== generation) return
          folders.value = result.folders
          notes.value = result.notes
        } catch {
          if (request === generation) error.value = true
        } finally {
          if (request === generation) loading.value = false
        }
      }
      void refresh()
      const back = () => {
        if (selectedNote.value) {
          selectedNote.value = null
          return true
        }
        if (foldersStack.value.length > 1) {
          foldersStack.value.pop()
          currentFolder.value = foldersStack.value.at(-1) ?? null
          void refresh()
          return true
        }
        return false
      }
      const openNote = async (note: VaultRelPath) => {
        const request = ++generation
        loading.value = true
        try {
          const result = await props.browser.note(note)
          if (request === generation) selectedNote.value = result
        } catch {
          if (request === generation) error.value = true
        } finally {
          if (request === generation) loading.value = false
        }
      }
      const button = (text: string, id: string, action: () => void) =>
        h('Button', { text, automationText: id, accessible: true, onTap: action, marginTop: 12 })
      return () =>
        h('Page', { automationText: 'notes-browser' }, [
          h('ActionBar', {
            title: selectedNote.value?.path ?? currentFolder.value ?? 'Vault',
            onNavigationButtonTap: back,
          }),
          selectedNote.value
            ? h('ScrollView', { automationText: 'note-source-scroll', onBackPressed: back }, [
                button('Back to notes', 'notes-back', back),
                h('TextView', {
                  text: selectedNote.value.text,
                  editable: false,
                  automationText: 'note-source',
                  accessible: true,
                  accessibilityLabel: selectedNote.value.path,
                }),
              ])
            : h('ScrollView', { automationText: 'notes-folder-scroll', onBackPressed: back }, [
                foldersStack.value.length > 1 ? button('Back', 'notes-back', back) : null,
                h('StackLayout', { padding: 20 }, [
                  loading.value ? h('ActivityIndicator', { busy: true }) : null,
                  error.value ? h('Label', { text: 'Could not load this folder.' }) : null,
                  error.value ? button('Retry', 'notes-retry', () => void refresh()) : null,
                  ...folders.value.map((folder) =>
                    button(folder.split('/').at(-1) ?? folder, `folder-${folder}`, () => {
                      currentFolder.value = folder
                      foldersStack.value.push(folder)
                      void refresh()
                    }),
                  ),
                  ...notes.value.map((note) =>
                    button(
                      note.split('/').at(-1) ?? note,
                      `note-${note}`,
                      () => void openNote(note),
                    ),
                  ),
                  !loading.value && !error.value && !folders.value.length && !notes.value.length
                    ? h('Label', { text: 'This folder is empty.' })
                    : null,
                  !loading.value ? button('Refresh', 'notes-refresh', () => void refresh()) : null,
                ]),
              ]),
        ])
    },
  })
}
