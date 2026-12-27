import { copyToClipboard } from '@nativescript/core/utils'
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
      const draftState = shallowRef<import('./note-drafts').NoteDraftState>()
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
        draftState.value = undefined
        input = undefined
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
            unsubscribe = opened.subscribe((draft) => {
              if (
                request === readGeneration &&
                side.value === 'edit' &&
                !controller.signal.aborted
              ) {
                draftState.value = draft
                text.value = draft.currentLFBody
                saved.value =
                  !draft.dirty && !draft.error && !draft.saving && draft.durability === 'saved-file'
                draftStatus.value =
                  draft.error ??
                  (draft.saving
                    ? 'Saving…'
                    : saved.value
                      ? 'Saved on this device'
                      : draft.durability === 'durable-draft'
                        ? 'Draft stored on this device'
                        : 'In memory only')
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
          if (!controller.signal.aborted) error.value = ''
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
          ++readGeneration
          confirmAbort.value = false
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
        ++readGeneration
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
              ? failure.message + '. Review the result again.'
              : 'Completion failed. Review the current result again.'
        } finally {
          busy.value = false
        }
      }
      const abort = async () => {
        ++readGeneration
        text.value = ''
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
              ? failure.message + '. Check newer changes before retrying.'
              : 'Abort refused. Check newer changes before retrying.'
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
            onNavigatedTo: viewport.startObservingKeyboard,
            onNavigatedFrom: () => {
              viewport.stopObservingKeyboard()
              controller.abort()
              ++readGeneration
              closeEditor()
              model.dismissRetainedMerge(inspection)
            },
          },
          [
            h(ActionBar, { title: 'Review retained merge' }),
            h(
              'GridLayout',
              {
                onLoaded: viewport.layoutKeyboardViewport,
                onLayoutChanged: viewport.layoutKeyboardViewport,
                paddingBottom: viewport.keyboardInset.value,
              },
              [
                h('ScrollView', [
                  h(
                    'StackLayout',
                    { padding: 20 },
                    settled
                      ? [label(outcome.value, 'merge-outcome')]
                      : [
                          label(`${inspection.remote} · ${inspection.branch}`, 'merge-identity'),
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
                          selected
                            ? label(
                                [
                                  ...new Set(
                                    [selected.base, selected.ours, selected.theirs].flatMap(
                                      (stage) =>
                                        stage ? [stage.path + ' · ' + stage.mode.toString(8)] : [],
                                    ),
                                  ),
                                ].join('\n'),
                                'merge-selected-path',
                              )
                            : null,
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
                            ? button(
                                'Edit result',
                                'merge-edit',
                                () => void loadSide('edit'),
                                !busy.value,
                              )
                            : null,
                          resultReady
                            ? h('TextView', {
                                automationText: 'merge-source',
                                text: text.value,
                                editable: !busy.value && !!draftState.value?.editable,
                                autocorrect: false,
                                autocapitalizationType: 'none',
                                accessibilityLabel: 'Full result source',
                                onLoaded: (event: { object: TextView }) => {
                                  input = event.object
                                },
                                onTextChange: (event: { value?: string; object: TextView }) => {
                                  const next = (event.value ?? event.object.text ?? '').replace(
                                    /\r\n?/g,
                                    '\n',
                                  )
                                  if (
                                    !editor.value ||
                                    busy.value ||
                                    next === text.value ||
                                    !draftState.value?.editable ||
                                    controller.signal.aborted
                                  )
                                    return
                                  try {
                                    editor.value.change(next)
                                  } catch {
                                    event.object.text = text.value
                                    error.value = 'Edit not saved. Reopen the result and retry.'
                                  }
                                  invalidateReview()
                                },
                                style: { height: 160, iosAccessibilityAdjustsFontSize: true },
                              })
                            : label(
                                text.value ||
                                  (review.value
                                    ? 'Review all paths before acknowledging.'
                                    : 'Choose a source to inspect it.'),
                                'merge-source-display',
                              ),
                          resultReady ? label(draftStatus.value, 'merge-draft-status') : null,
                          ...(draftState.value?.recoveredLFBodies ?? []).map((body, index) =>
                            button(
                              'Copy recovered text ' + (index + 1),
                              'merge-copy-' + index,
                              () => void copyToClipboard(body),
                            ),
                          ),
                          draftState.value?.error
                            ? button(
                                'Copy current text',
                                'merge-copy-current',
                                () => void copyToClipboard(text.value),
                              )
                            : null,
                          resultReady
                            ? button(
                                saved.value ? 'Done' : 'Save result',
                                'merge-save',
                                () => void save(),
                                !busy.value && !settled && !!draftState.value?.editable,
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
                                `Exact result paths (${Object.keys(review.value.entries).length}):\n${Object.entries(
                                  review.value.entries,
                                )
                                  .map(
                                    ([name, entry]) =>
                                      `${name} (${entry.oid}, ${entry.mode.toString(8)})`,
                                  )
                                  .join(
                                    '\n',
                                  )}\nOmitted contributions: ${review.value.omissions.join('; ') || 'none'}.`,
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
                                () =>
                                  confirmAbort.value ? void abort() : (confirmAbort.value = true),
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
                                'Restore the original files? Abort stops if it would overwrite newer changes.',
                                'merge-abort-warning',
                              )
                            : null,
                          error.value ? label(error.value, 'merge-error') : null,
                        ],
                  ),
                ]),
              ],
            ),
          ],
        )
      }
    },
  })
}
