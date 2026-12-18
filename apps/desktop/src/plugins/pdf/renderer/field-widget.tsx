import type { TemplateField } from '../shared/template-fields'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'

export interface WidgetProps {
  field: TemplateField
  value: string
  onChange: (value: string) => void
  id?: string
  invalid?: boolean
}

const NONE = '__none__'

export function FieldWidget({ field, value, onChange, id, invalid }: WidgetProps) {
  const a11y = { id, 'aria-invalid': invalid === true ? true : undefined }
  switch (field.type) {
    case 'textarea':
      return (
        <Textarea
          data-convert-field={field.key}
          {...a11y}
          rows={4}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      )
    case 'date':
      return (
        <Input
          data-convert-field={field.key}
          {...a11y}
          type="date"
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      )
    case 'number':
      return (
        <Input
          data-convert-field={field.key}
          {...a11y}
          type="number"
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      )
    case 'select':
      return (
        <Select
          value={value === '' ? NONE : value}
          onValueChange={(v) => onChange(v === NONE ? '' : v)}
        >
          <SelectTrigger className="w-full" data-convert-field={field.key} {...a11y}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>—</SelectItem>
            {(field.options ?? []).map((o) => (
              <SelectItem key={o} value={o}>
                {o}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )
    case 'checkbox':
      return (
        <Checkbox
          data-convert-field={field.key}
          {...a11y}
          checked={value === 'true'}
          onCheckedChange={(c) => onChange(c === true ? 'true' : 'false')}
        />
      )
    default:
      return (
        <Input
          data-convert-field={field.key}
          {...a11y}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      )
  }
}
