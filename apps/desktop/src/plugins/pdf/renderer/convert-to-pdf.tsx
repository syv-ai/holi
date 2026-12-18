import type { TemplateField } from '../shared/template-fields'
import { useSetAtom } from 'jotai'
import { useEffect, useId, useMemo, useState } from 'react'
import { TriangleAlert } from 'lucide-react'
import { toast } from 'sonner'
import { openDocumentAtom } from '@/plugin-api'
import { pdfCap, readNoteText } from './pdf-cap'
import { FieldWidget } from './field-widget'
import { metaFromValues, missingRequired, fieldValuesFor } from '../shared/pdf-fields'
import { Button } from '@/components/ui/button'
import { DialogBody, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

function LabelledField({
  label,
  horizontal = false,
  required = false,
  error,
  children,
}: {
  label: string
  horizontal?: boolean
  required?: boolean
  error?: string
  children: (id: string) => React.ReactNode
}): React.JSX.Element {
  const id = useId()
  const caption = (
    <FieldLabel htmlFor={id}>
      {label}
      {required && <span className="text-destructive"> *</span>}
    </FieldLabel>
  )
  return (
    <Field orientation={horizontal ? 'horizontal' : 'vertical'}>
      {caption}
      {children(id)}
      {error !== undefined && <FieldError>{error}</FieldError>}
    </Field>
  )
}

interface TemplateOption {
  name: string
  slug: string
  description: string
  fields: TemplateField[]
  warnings: string[]
}

export function ConvertToPdf({
  remote,
  path,
  onClose,
}: {
  remote: string
  path: string
  onClose: () => void
}): React.JSX.Element {
  const [templates, setTemplates] = useState<TemplateOption[] | null>(null)
  const [slug, setSlug] = useState<string>('')
  const [values, setValues] = useState<Record<string, string>>({})
  const [noteText, setNoteText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [missing, setMissing] = useState<ReadonlySet<string>>(new Set())
  const [renderWarnings, setRenderWarnings] = useState<string[] | null>(null)
  const name = path.split('/').at(-1) ?? path
  const selected = templates?.find((t) => t.slug === slug) ?? null

  const today = useMemo(() => {
    const d = new Date()
    const p = (n: number) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
  }, [])

  useEffect(() => {
    let live = true
    void pdfCap
      .templates(remote)
      .then((list) => {
        if (!live) return
        setTemplates(list)
        setSlug(list[0]?.slug ?? '')
      })
      .catch((e: unknown) => live && setError(e instanceof Error ? e.message : String(e)))
    return () => {
      live = false
    }
  }, [remote])

  useEffect(() => {
    let live = true
    void readNoteText(remote, path)
      .then((text) => live && setNoteText(text))
      .catch(() => live && setNoteText(''))
    return () => {
      live = false
    }
  }, [remote, path])

  useEffect(() => {
    const tpl = templates?.find((t) => t.slug === slug) ?? null
    if (tpl === null) {
      setValues({})
      return
    }
    setValues(fieldValuesFor(tpl.fields, path, noteText, today))
  }, [slug, templates, today, path, noteText])

  const openTab = useSetAtom(openDocumentAtom)

  const convert = async () => {
    if (selected === null) return
    const empty = missingRequired(selected.fields, values)
    setMissing(new Set(empty.map((f) => f.key)))
    if (empty.length > 0) {
      setError(null)
      return
    }
    setBusy(true)
    setError(null)
    try {
      const meta = metaFromValues(selected.fields, values)
      const { pdfPath, vaultPath, warnings } = await pdfCap.render(remote, {
        path,
        template: slug,
        unique: true,
        meta,
      })
      if (vaultPath !== null) openTab(vaultPath)
      toast.success('PDF saved', { description: vaultPath ?? pdfPath })
      if (warnings.length > 0) {
        setRenderWarnings(warnings)
        setBusy(false)
        return
      }
      onClose()
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e))
      setBusy(false)
    }
  }

  if (renderWarnings !== null) {
    return (
      <>
        <DialogHeader>
          <DialogTitle>
            Converted <span className="font-mono text-foreground">{name}</span>
          </DialogTitle>
        </DialogHeader>
        <DialogBody>
          <div
            role="status"
            data-convert-warnings
            className="flex gap-2 rounded-md bg-muted px-2.5 py-2 type-caption text-foreground"
          >
            <TriangleAlert className="mt-px size-3.5 shrink-0 text-muted-foreground" />
            <div className="flex min-w-0 flex-col gap-1">
              <p className="font-medium">
                The PDF is made, but not everything came out as written:
              </p>
              <ul className="flex list-disc flex-col gap-0.5 pl-4 break-words">
                {renderWarnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </div>
          </div>
        </DialogBody>
        <DialogFooter>
          <Button data-convert-done onClick={onClose}>
            Done
          </Button>
        </DialogFooter>
      </>
    )
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          Convert <span className="font-mono text-foreground">{name}</span> to PDF
        </DialogTitle>
      </DialogHeader>
      <DialogBody>
        {templates === null && error === null && (
          <div role="status" aria-label="Loading templates" className="flex flex-col gap-1">
            <span className="block h-3.5 w-16 rounded-md motion-shimmer" />
            <span className="block h-9 w-full rounded-md motion-shimmer" />
          </div>
        )}
        {templates !== null && templates.length === 0 && (
          <p className="type-caption">
            No templates in this vault. Expected a seeded <span className="font-mono">Plain</span>{' '}
            under <span className="font-mono">.holi/document-templates/</span>.
          </p>
        )}
        {templates !== null && templates.length > 0 && (
          <LabelledField label="Template">
            {(id) => (
              <Select value={slug} onValueChange={setSlug}>
                <SelectTrigger id={id} className="w-full" data-convert-template>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {templates.map((t) => (
                    <SelectItem key={t.slug} value={t.slug}>
                      {t.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </LabelledField>
        )}

        {selected !== null && selected.warnings.length > 0 && (
          <div className="flex gap-2 rounded-md bg-muted px-2.5 py-2 type-caption text-foreground">
            <TriangleAlert className="mt-px size-3.5 shrink-0 text-muted-foreground" />
            <div className="flex min-w-0 flex-col gap-1">
              <p className="font-medium">
                This template&rsquo;s manifest had problems, so Holi used safe defaults:
              </p>
              <ul className="flex list-disc flex-col gap-0.5 pl-4 break-words">
                {selected.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </div>
          </div>
        )}

        {selected !== null &&
          selected.fields.map((f) => {
            const invalid = missing.has(f.key)
            const widget = (id?: string) => (
              <FieldWidget
                field={f}
                id={id}
                invalid={invalid}
                value={values[f.key] ?? ''}
                onChange={(v) => {
                  setValues((prev) => ({ ...prev, [f.key]: v }))
                  if (invalid) {
                    setMissing((prev) => {
                      const next = new Set(prev)
                      next.delete(f.key)
                      return next
                    })
                  }
                }}
              />
            )
            return f.type === 'checkbox' ? (
              <LabelledField key={f.key} label={f.label} horizontal>
                {(id) => widget(id)}
              </LabelledField>
            ) : (
              <LabelledField
                key={f.key}
                label={f.label}
                required={f.required}
                error={invalid ? `${f.label} is required.` : undefined}
              >
                {(id) => widget(id)}
              </LabelledField>
            )
          })}
      </DialogBody>
      <DialogFooter
        status={
          error !== null && (
            <p role="alert" className="text-xs text-pretty break-words text-destructive">
              {error}
            </p>
          )
        }
      >
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button data-convert-confirm disabled={busy || slug === ''} onClick={() => void convert()}>
          {busy ? 'Converting…' : 'Convert'}
        </Button>
      </DialogFooter>
    </>
  )
}
