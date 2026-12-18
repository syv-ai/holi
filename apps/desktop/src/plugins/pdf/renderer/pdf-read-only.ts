export const MAKE_READ_ONLY = 'holi:make-marks-read-only'
export const MAKE_EDITABLE = 'holi:make-marks-editable'

export interface Mark {
  id: string
  pageIndex: number
  type: number
  flags?: string[]
}

export function isLockable(type: number): boolean {
  return type !== 2 && type !== 16 && type !== 20
}

export function withReadOnly(flags: readonly string[] | undefined): string[] {
  const list = [...(flags ?? [])]
  return list.includes('readOnly') ? list : [...list, 'readOnly']
}

export function withoutReadOnly(flags: readonly string[] | undefined): string[] {
  return (flags ?? []).filter((flag) => flag !== 'readOnly')
}

export function readOnlyState(marks: readonly Pick<Mark, 'type' | 'flags'>[]): {
  editable: number
  readOnly: number
} {
  let editable = 0
  let readOnly = 0
  for (const mark of marks) {
    if (!isLockable(mark.type)) continue
    if (mark.flags?.includes('readOnly')) readOnly += 1
    else editable += 1
  }
  return { editable, readOnly }
}

export function marksIn(state: unknown, documentId: string): Mark[] {
  const byUid = (
    state as {
      plugins?: {
        annotation?: {
          documents?: Record<string, { byUid?: Record<string, { object?: Mark }> } | undefined>
        }
      }
    }
  )?.plugins?.annotation?.documents?.[documentId]?.byUid
  if (byUid === undefined) return []
  return Object.values(byUid).flatMap((tracked) =>
    tracked.object === undefined ? [] : [tracked.object],
  )
}
