import { useNoteFormViewport } from './note-form-viewport'
import { type TextView, AccessibilityRole, AccessibilityState } from '@nativescript/core'
import { ActionBar, defineComponent, h, onUnmounted, ref, shallowRef } from 'nativescript-vue'
import type { RetainedMergeInspection } from './working-copy'
import type { RetainedResolutionEditor, createMobileShell } from './shell-model'
import { createCancellation } from './device-auth'

type Shell = ReturnType<typeof createMobileShell>
type MergeReview = NonNullable<Awaited<ReturnType<Shell['reviewRetainedMerge']>>>

const button = (text: string, id: string, action: () => void, enabled = true) =>
  h('Button', {
    text,
    automationText: id,
    isEnabled: enabled,
    accessible: true,
    accessibilityRole: AccessibilityRole.Button,
    accessibilityState: enabled ? AccessibilityState.Unchecked : AccessibilityState.Disabled,
    onTap: action,
    style: { iosAccessibilityAdjustsFontSize: true },
  })
const label = (text: string, id: string) =>
  h('Label', {
    text,
    automationText: id,
    textWrap: true,
    style: { iosAccessibilityAdjustsFontSize: true },
  })

export function createRetainedMergeView(model: Shell, inspection: RetainedMergeInspection) {
  return defineComponent({
    name: 'HoliRetainedMerge',
    setup() {
      const viewport = useNoteFormViewport()
      let input: TextView | undefined
      const pathIndex = ref(0)
      const side = ref<'base' | 'ours' | 'theirs' | 'result' | 'edit'>('base')
      const text = ref('')
      const saved = ref(false)
      const draftStatus = ref('Open the result to inspect its local draft status.')
      const editor = shallowRef<RetainedResolutionEditor>()
      const review = shallowRef<MergeReview>()
      const error = ref('')
      const confirmAbort = ref(false)
      const busy = ref(false)
      const controller = createCancellation()
      let unsubscribe: (() => void) | undefined
      let readGeneration = 0
      const acknowledged = ref(false)
      const outcome = ref('')
      const path = () => {
        const conflict = inspection.conflicts[pathIndex.value]
        return conflict?.ours?.path ?? conflict?.theirs?.path ?? conflict?.base?.path ?? ''
      }
      const invalidateReview = () => {
        review.value = undefined
        acknowledged.value = false
      }
      const closeEditor = () => {
        unsubscribe?.()
        unsubscribe = undefined
        editor.value?.detach()
        editor.value = undefined
      }
      const loadSide = async (value: 'base' | 'ours' | 'theirs' | 'result' | 'edit') => {
        confirmAbort.value = false
        invalidateReview()
        const request = ++readGeneration
        side.value = value
        text.value = ''
        saved.value = false
        error.value = ''
        closeEditor()
        if (value === 'edit') {
          try {
            const opened = await model.openRetainedMergeResolution(
              inspection,
              path(),
              controller.signal,
            )
            if (!opened || request !== readGeneration || controller.signal.aborted) {
              opened?.detach()
              return
            }
            editor.value = opened
            text.value = opened.getState().currentLFBody
            const initialDraft = opened.getState()
            saved.value = !initialDraft.dirty
            draftStatus.value = `${initialDraft.dirty ? 'Unsaved' : 'Saved'} · ${initialDraft.durability}${initialDraft.recoveredLFBodies?.length ? ' · recovered draft available' : ''}`
            unsubscribe = opened.subscribe((draft) => {
              if (
                request === readGeneration &&
                side.value === 'edit' &&
                !controller.signal.aborted
              ) {
                text.value = draft.currentLFBody
                saved.value = !draft.dirty
                draftStatus.value = `${draft.dirty ? 'Unsaved' : 'Saved'} · ${draft.durability}${draft.recoveredLFBodies?.length ? ' · recovered draft available' : ''}`
                invalidateReview()
              }
            })
          } catch (failure) {
            if (request === readGeneration)
              error.value = failure instanceof Error ? failure.message : 'Could not open result.'
          }
          return
        }
        try {
          const stage =
            value === 'result' ? undefined : inspection.conflicts[pathIndex.value]?.[value]
          const result =
            value === 'result'
              ? await model.readRetainedMergeResult(inspection, path(), controller.signal)
              : (await model.readRetainedMergeSide(
                  inspection,
                  stage?.path ?? path(),
                  value,
                  controller.signal,
                )) && model.getState().retainedMergeSide?.content
          if (request !== readGeneration || controller.signal.aborted) return
          if (!result) text.value = 'Retained source is unavailable. Refresh and retry.'
          else if (result.kind === 'missing') text.value = 'This source is absent.'
          else if (result.kind === 'binary')
            text.value = 'Binary source; text inspection is unavailable.'
          else if (result.kind === 'structural')
            text.value = 'Structural conflict; this path is not a text file.'
          else text.value = result.text.length ? result.text : '(Present, empty file.)'
        } catch (failure) {
          if (request === readGeneration)
            error.value = failure instanceof Error ? failure.message : 'Could not read source.'
        }
      }
      const save = async () => {
        if (!editor.value) return
        try {
          input?.dismissSoftInput()
          busy.value = true
          await editor.value.save()
          const draft = editor.value.getState()
          saved.value = !draft.dirty
          draftStatus.value = `Saved · ${draft.durability}${draft.recoveredLFBodies?.length ? ' · recovered draft available' : ''}`
          error.value = ''
        } catch (failure) {
          saved.value = false
          error.value = failure instanceof Error ? failure.message : 'Draft was not saved.'
        } finally {
          busy.value = false
        }
      }
      const performReview = async () => {
        try {
          busy.value = true
          error.value = ''
          closeEditor()
          side.value = 'base'
          text.value = ''
          invalidateReview()
          const current = await model.reviewRetainedMerge(inspection, controller.signal)
          if (controller.signal.aborted) return
          review.value = current ?? undefined
          if (!current) error.value = 'Review is unavailable. Refresh retained evidence and retry.'
        } catch (failure) {
          error.value = failure instanceof Error ? failure.message : 'Review failed. Retry.'
        } finally {
          busy.value = false
        }
      }
      const acknowledge = async () => {
        if (!review.value) return
        const current = review.value
        try {
          busy.value = true
          if (!(await model.acknowledgeRetainedMerge(current, controller.signal))) {
            invalidateReview()
            error.value = 'The exact result changed. Review it again before completion.'
          } else acknowledged.value = true
        } catch (failure) {
          invalidateReview()
          error.value =
            failure instanceof Error ? failure.message : 'Review could not be acknowledged.'
        } finally {
          busy.value = false
        }
      }
      const complete = async () => {
        error.value = ''
        if (!review.value) return
        try {
          busy.value = true
          const completed = await model.completeRetainedMerge(
            review.value,
            {
              message: 'Resolve retained merge',
              author: { name: 'Holi Mobile', email: 'mobile@localhost' },
            },
            controller.signal,
          )
          if (completed) outcome.value = 'Merge completed locally. No changes were synchronized.'
          else {
            invalidateReview()
            error.value = 'Completion was refused. Review the current result again.'
          }
        } catch (failure) {
          invalidateReview()
          error.value =
            failure instanceof Error
              ? failure.message
              : 'Completion failed; local result remains available.'
        } finally {
          busy.value = false
        }
      }
      const abort = async () => {
        closeEditor()
        invalidateReview()
        error.value = ''
        try {
          busy.value = true
          if (await model.abortRetainedMerge(inspection, controller.signal))
            outcome.value = 'Merge aborted locally. No changes were synchronized.'
          else {
            invalidateReview()
            error.value = 'Abort was refused because newer or unrelated work would be affected.'
          }
        } catch (failure) {
          error.value =
            failure instanceof Error
              ? failure.message
              : 'Abort was refused; newer work was preserved.'
        } finally {
          busy.value = false
          confirmAbort.value = false
        }
      }
      onUnmounted(() => {
        controller.abort()
        ++readGeneration
        closeEditor()
        model.dismissRetainedMerge(inspection)
      })
      return () => {
        const selected = inspection.conflicts[pathIndex.value]
        const resultReady = side.value === 'edit' && editor.value && !outcome.value
        const settled = Boolean(outcome.value)
        return h(
          'Page',
          {
            automationText: 'retained-merge-page',
            style: { iosAccessibilityAdjustsFontSize: true },
            enableSwipeBackNavigation: !busy.value,
          },
          [
            h(ActionBar, { title: 'Review retained merge' }),
            h(
              'ScrollView',
              {
                onLoaded: viewport.startObservingKeyboard,
                onLayoutChanged: viewport.layoutKeyboardViewport,
                marginBottom: viewport.keyboardInset.value,
              },
              [
                h('StackLayout', { padding: 20 }, [
                  label(
                    `Merge ${inspection.id} · ${inspection.remote} (${inspection.branch})`,
                    'merge-identity',
                  ),
                  ...inspection.conflicts.map((item, index) =>
                    button(
                      item.ours?.path ??
                        item.theirs?.path ??
                        item.base?.path ??
                        'Structural conflict',
                      `merge-path-${index}`,
                      () => {
                        ++readGeneration
                        closeEditor()
                        pathIndex.value = index
                        side.value = 'base'
                        text.value = ''
                        invalidateReview()
                      },
                      !busy.value && !settled,
                    ),
                  ),
                  selected ? label(`Selected path: ${path()}`, 'merge-selected-path') : null,
                  ...(['base', 'ours', 'theirs', 'result'] as const).map((value) =>
                    button(
                      value === 'ours'
                        ? 'Local'
                        : value === 'theirs'
                          ? 'Incoming'
                          : value[0]!.toUpperCase() + value.slice(1),
                      `merge-side-${value}`,
                      () => void loadSide(value),
                      !busy.value && !!selected && !settled,
                    ),
                  ),
                  !settled && selected
                    ? button('Edit result', 'merge-edit', () => void loadSide('edit'), !busy.value)
                    : null,
                  resultReady
                    ? h('TextView', {
                        automationText: 'merge-source',
                        text: text.value,
                        editable: !busy.value,
                        onLoaded: (event: { object: TextView }) => {
                          input = event.object
                        },
                        onTextChange: (event: { value: string }) => {
                          if (
                            !editor.value ||
                            busy.value ||
                            event.value === text.value ||
                            controller.signal.aborted
                          )
                            return
                          editor.value.change(event.value)
                          text.value = event.value
                          saved.value = false
                          invalidateReview()
                        },
                        style: { height: 160, iosAccessibilityAdjustsFontSize: true },
                      })
                    : label(text.value || 'Choose a source to inspect it.', 'merge-source-display'),
                  resultReady ? label(draftStatus.value, 'merge-draft-status') : null,
                  resultReady
                    ? button(
                        saved.value ? 'Draft saved' : 'Save local draft',
                        'merge-save',
                        () => void save(),
                        !busy.value && !settled,
                      )
                    : null,
                  !settled
                    ? button(
                        'Review exact result',
                        'merge-review',
                        () => void performReview(),
                        !busy.value && (!resultReady || saved.value),
                      )
                    : null,
                  review.value
                    ? label(
                        `Exact result paths (${Object.keys(review.value.entries).length}): ${Object.entries(
                          review.value.entries,
                        )
                          .map(([name, entry]) => `${name} (${entry.oid}, ${entry.mode})`)
                          .join(
                            '; ',
                          )}. Omitted contributions: ${review.value.omissions.join('; ') || 'none'}.`,
                        'merge-exact-review',
                      )
                    : null,
                  review.value && !acknowledged.value
                    ? button(
                        'Acknowledge this exact result',
                        'merge-acknowledge',
                        () => void acknowledge(),
                        !busy.value,
                      )
                    : null,
                  !settled && review.value && acknowledged.value
                    ? button(
                        'Complete merge locally',
                        'merge-complete',
                        () => void complete(),
                        !busy.value,
                      )
                    : null,
                  !settled
                    ? button(
                        confirmAbort.value ? 'Confirm abort' : 'Abort merge…',
                        confirmAbort.value ? 'merge-abort-confirm' : 'merge-abort',
                        () => (confirmAbort.value ? void abort() : (confirmAbort.value = true)),
                        !busy.value,
                      )
                    : null,
                  confirmAbort.value
                    ? button(
                        'Cancel',
                        'merge-abort-cancel',
                        () => {
                          confirmAbort.value = false
                        },
                        !busy.value,
                      )
                    : null,
                  confirmAbort.value
                    ? label(
                        'Abort restores merge-owned paths only. Newer overlapping work can refuse this operation.',
                        'merge-abort-warning',
                      )
                    : null,
                  error.value ? label(error.value, 'merge-error') : null,
                  outcome.value ? label(outcome.value, 'merge-outcome') : null,
                ]),
              ],
            ),
          ],
        )
      }
    },
  })
}
