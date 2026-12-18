import type { TemplateField, TemplateFieldType } from '../shared/template-fields'

/** @public */
export function typstString(s: string): string {
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/** @public */
export function coerceMeta(fields: TemplateField[], values: Record<string, string>): string {
  const entries: string[] = []
  for (const f of fields) {
    if (f.type === 'checkbox') {
      entries.push(`${f.key}: ${values[f.key] === 'true' ? 'true' : 'false'}`)
      continue
    }
    const raw = values[f.key]
    if (raw === undefined || raw === '') continue
    entries.push(`${f.key}: ${coerceValue(f.type, raw)}`)
  }
  if (entries.length === 0) return '(:)'
  return `(${entries.join(', ')})`
}

function coerceValue(type: TemplateFieldType, raw: string): string {
  switch (type) {
    case 'number': {
      const n = Number(raw)
      if (!Number.isFinite(n)) throw new Error(`invalid number for template field: ${raw}`)
      return String(n)
    }
    case 'date':
      return typstDatetime(raw)
    default:
      return typstString(raw)
  }
}

function typstDatetime(raw: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw)
  if (m === null) throw new Error(`invalid date for template field: ${raw}`)
  return `datetime(year: ${Number(m[1])}, month: ${Number(m[2])}, day: ${Number(m[3])})`
}

export interface WrapperInput {
  templateDir: string
  notePath: string
  assetsDir: string
  fields: TemplateField[]
  meta: Record<string, string>
}

export function composeWrapper({
  templateDir,
  notePath,
  assetsDir,
  fields,
  meta,
}: WrapperInput): string {
  return (
    `#import ${typstString(`${templateDir}/template.typ`)}: doc\n` +
    `#doc(${typstString(notePath)}, meta: ${coerceMeta(fields, meta)}, assets: ${typstString(assetsDir)})\n`
  )
}
