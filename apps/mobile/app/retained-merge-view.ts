import { AccessibilityRole, AccessibilityState } from '@nativescript/core'
import { ActionBar, defineComponent, h, onUnmounted, ref, shallowRef } from 'nativescript-vue'
import type { RetainedMergeInspection, RetainedMergeSide } from './working-copy'
import type { RetainedResolutionEditor } from './shell-model'
import { createCancellation } from './device-auth'
import { utf8Decode } from './utf8'
import type { AcquisitionSignal } from './working-copy'

export type MergeViewModel = {
  inspectRetainedMerge(signal?: AcquisitionSignal): Promise<RetainedMergeInspection | null>
  readRetainedMergeSide(
    inspection: RetainedMergeInspection,
    path: string,
    side: RetainedMergeSide,
    signal?: AcquisitionSignal,
  ): Promise<unknown>
  openRetainedMergeResolution(
    inspection: RetainedMergeInspection,
    path: string,
    signal?: AcquisitionSignal,
  ): Promise<RetainedResolutionEditor | null>
  dismissRetainedMerge(inspection: RetainedMergeInspection): boolean
  abortRetainedMerge(inspection: RetainedMergeInspection): Promise<boolean>
  reviewRetainedMerge(inspection: RetainedMergeInspection): Promise<MergeReview | null>
  acknowledgeRetainedMerge(review: MergeReview): Promise<boolean>
  completeRetainedMerge(
    review: MergeReview,
    metadata: { message: string; author: { name: string; email: string } },
  ): Promise<boolean>
}

type MergeReview = {
  mergeId: string
  entries: Readonly<Record<string, { oid: string; mode: number }>>
  omissions: readonly string[]
}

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

export function createRetainedMergeView(model: MergeViewModel) {
  return defineComponent({
    name: 'HoliRetainedMerge',
    props: { inspection: { type: Object, required: true } },
    setup(props) {
      const inspection = props.inspection as RetainedMergeInspection
      const pathIndex = ref(0)
      const side = ref<'base' | 'ours' | 'theirs' | 'result'>('base')
      const text = ref('')
      const editor = shallowRef<RetainedResolutionEditor>()
      const review = shallowRef<MergeReview>()
      const error = ref('')
      const confirmAbort = ref(false)
      const busy = ref(false)
      const controller = createCancellation()
      let unsubscribe: (() => void) | undefined
      const acknowledged = ref(false)
      const outcome = ref('')
      const path = () => {
        const conflict = inspection.conflicts[pathIndex.value]
        return conflict?.ours?.path ?? conflict?.theirs?.path ?? conflict?.base?.path ?? ''
      }
      const loadSide = async (value: 'base' | 'ours' | 'theirs' | 'result') => {
        side.value = value
        error.value = ''
        if (value === 'result') {
          try {
            editor.value ??=
              (await model.openRetainedMergeResolution(inspection, path(), controller.signal)) ??
              undefined
            if (!editor.value) return
            text.value = editor.value.getState().currentLFBody
            unsubscribe?.()
            unsubscribe = (
              editor.value as RetainedResolutionEditor & {
                subscribe?: (
                  listener: (state: import('./note-drafts').NoteDraftState) => void,
                ) => () => void
              }
            ).subscribe?.((draft) => {
              if (!controller.signal.aborted && side.value === 'result')
                text.value = draft.currentLFBody
            })
          } catch (failure) {
            error.value = failure instanceof Error ? failure.message : 'Could not open result.'
          }
          return
        }
        try {
          const read = (await model.readRetainedMergeSide(
            inspection,
            path(),
            value,
            controller.signal,
          )) as { present: false } | { present: true; bytes: Uint8Array } | null
          if (!read) text.value = 'Retained source is unavailable. Refresh and retry.'
          else if (!read.present) text.value = 'This source is absent.'
          else {
            try {
              text.value = utf8Decode(read.bytes)
            } catch {
              text.value = 'Binary source; text inspection is unavailable.'
            }
          }
        } catch (failure) {
          error.value = failure instanceof Error ? failure.message : 'Could not read source.'
        }
      }
      const save = async () => {
        if (!editor.value) return
        try {
          editor.value.change(text.value)
          await editor.value.save()
          error.value = ''
        } catch (failure) {
          error.value = failure instanceof Error ? failure.message : 'Draft was not saved.'
        }
      }
      const performReview = async () => {
        try {
          busy.value = true
          const current = await model.reviewRetainedMerge(inspection)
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
        try {
          busy.value = true
          if (!(await model.acknowledgeRetainedMerge(review.value)))
            error.value = 'The exact result changed. Review it again before completion.'
          else acknowledged.value = true
        } catch (failure) {
          error.value =
            failure instanceof Error ? failure.message : 'Review could not be acknowledged.'
        } finally {
          busy.value = false
        }
      }
      const complete = async () => {
        if (!review.value) return
        try {
          busy.value = true
          if (
            !(await model.completeRetainedMerge(review.value, {
              message: 'Resolve retained merge',
              author: { name: 'Holi Mobile', email: 'mobile@localhost' },
            }))
          )
            error.value = 'Completion was refused. Your local result remains available.'
          else outcome.value = 'Merge completed locally. No changes were synchronized.'
        } catch (failure) {
          error.value =
            failure instanceof Error
              ? failure.message
              : 'Completion failed; local result remains available.'
        } finally {
          busy.value = false
        }
      }
      const abort = async () => {
        try {
          busy.value = true
          if (!(await model.abortRetainedMerge(inspection)))
            error.value = 'Abort was refused because newer or unrelated work would be affected.'
          else outcome.value = 'Merge aborted locally. No changes were synchronized.'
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
        unsubscribe?.()
        editor.value?.detach()
        model.dismissRetainedMerge(inspection)
      })
      return () => {
        const selected = inspection.conflicts[pathIndex.value]
        const resultReady = side.value === 'result'
        return h(
          'Page',
          {
            automationText: 'retained-merge-page',
            style: { iosAccessibilityAdjustsFontSize: true },
          },
          [
            h(ActionBar, { title: 'Review retained merge' }),
            h('ScrollView', {}, [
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
                      pathIndex.value = index
                      side.value = 'base'
                      text.value = ''
                    },
                    !busy.value,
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
                    value === 'result' ? 'merge-edit' : `merge-side-${value}`,
                    () => void loadSide(value),
                    !busy.value && !!selected,
                  ),
                ),
                resultReady
                  ? h('TextView', {
                      automationText: 'merge-source',
                      text: text.value,
                      editable: true,
                      textChange: (event: { value: string }) => {
                        text.value = event.value
                        review.value = undefined
                        acknowledged.value = false
                      },
                      style: { minHeight: 240, iosAccessibilityAdjustsFontSize: true },
                    })
                  : label(text.value || 'Choose a source to inspect it.', 'merge-source-display'),
                resultReady
                  ? button('Save local draft', 'merge-save', () => void save(), !busy.value)
                  : null,
                button(
                  'Review exact result',
                  'merge-review',
                  () => void performReview(),
                  !busy.value,
                ),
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
                review.value
                  ? button(
                      'Acknowledge this exact result',
                      'merge-acknowledge',
                      () => void acknowledge(),
                      !busy.value,
                    )
                  : null,
                review.value && acknowledged.value
                  ? button(
                      'Complete merge locally',
                      'merge-complete',
                      () => void complete(),
                      !busy.value,
                    )
                  : null,
                button(
                  confirmAbort.value ? 'Confirm abort' : 'Abort merge…',
                  confirmAbort.value ? 'merge-abort-confirm' : 'merge-abort',
                  () => (confirmAbort.value ? void abort() : (confirmAbort.value = true)),
                  !busy.value,
                ),
                confirmAbort.value
                  ? label(
                      'Abort restores merge-owned paths only. Newer overlapping work can refuse this operation.',
                      'merge-abort-warning',
                    )
                  : null,
                error.value ? label(error.value, 'merge-error') : null,
                outcome.value ? label(outcome.value, 'merge-outcome') : null,
              ]),
            ]),
          ],
        )
      }
    },
  })
}
