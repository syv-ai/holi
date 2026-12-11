export type TemplateFieldType = 'text' | 'textarea' | 'date' | 'select' | 'number' | 'checkbox'

export interface TemplateField {
  key: string
  label: string
  type: TemplateFieldType
  required: boolean
  default?: string
  options?: string[]
}

export function initialValue(field: TemplateField, today: string): string {
  if (field.default !== undefined) {
    return field.default === 'today' && field.type === 'date' ? today : field.default
  }
  if (field.type === 'date') return today
  if (field.type === 'checkbox') return 'false'
  return ''
}

export interface ParsedFields {
  fields: TemplateField[]
  warnings: string[]
}

const FIELD_TYPES: readonly TemplateFieldType[] = [
  'text',
  'textarea',
  'date',
  'select',
  'number',
  'checkbox',
]

function isRealISODate(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s)
  if (m === null) return false
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const dt = new Date(Date.UTC(y, mo - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d
}

export function parseFields(raw: unknown): ParsedFields {
  const fields: TemplateField[] = []
  const warnings: string[] = []
  if (!Array.isArray(raw)) return { fields, warnings }

  raw.forEach((f, i) => {
    if (typeof f !== 'object' || f === null) {
      warnings.push(`field #${i} is not an object and was ignored`)
      return
    }
    const g = f as Record<string, unknown>
    if (typeof g.key !== 'string') {
      warnings.push(`field #${i} has no "key" and was ignored`)
      return
    }
    const key = g.key

    let type: TemplateFieldType = 'text'
    if (typeof g.type === 'string') {
      if ((FIELD_TYPES as readonly string[]).includes(g.type)) {
        type = g.type as TemplateFieldType
      } else {
        warnings.push(`field "${key}": unknown type "${g.type}", using text`)
      }
    }

    const options =
      Array.isArray(g.options) && g.options.every((o) => typeof o === 'string')
        ? (g.options as string[])
        : undefined
    if (type === 'select' && (options === undefined || options.length === 0)) {
      warnings.push(`field "${key}": select has no options, using text`)
      type = 'text'
    }

    let def: string | undefined = typeof g.default === 'string' ? g.default : undefined
    if (
      type === 'date' &&
      def !== undefined &&
      def !== 'today' &&
      def !== '' &&
      !isRealISODate(def)
    ) {
      warnings.push(
        `field "${key}": default "${def}" is not a valid date (use YYYY-MM-DD or "today"), ignoring it`,
      )
      def = undefined
    }

    fields.push({
      key,
      label: typeof g.label === 'string' ? g.label : key,
      type,
      required: g.required === true,
      ...(def !== undefined ? { default: def } : {}),
      ...(type === 'select' && options !== undefined ? { options } : {}),
    })
  })

  return { fields, warnings }
}
