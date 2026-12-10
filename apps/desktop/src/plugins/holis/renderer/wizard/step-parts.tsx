import { Clock } from 'lucide-react'
import { cloneElement, isValidElement, useId } from 'react'
import { Badge } from '@/components/ui/badge'
import { FramePanel } from '@/components/ui/frame'
import { IconTile } from '@/components/ui/icon-tile'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'

export function FormField({
  label,
  required,
  error,
  orientation = 'vertical',
  children,
}: {
  label: string
  required?: boolean
  error?: string
  orientation?: 'vertical' | 'horizontal'
  children: React.ReactElement<{ id?: string }>
}): React.JSX.Element {
  const id = useId()
  const linkable =
    isValidElement(children) && [Input, Textarea, Switch].includes(children.type as never)
  const control = linkable ? cloneElement(children, { id }) : children
  const caption = (
    <>
      {label}
      {required === true && <span className="text-destructive"> *</span>}
    </>
  )
  return (
    <Field orientation={orientation}>
      <FieldLabel htmlFor={linkable ? id : undefined} className="type-caption font-normal">
        {caption}
      </FieldLabel>
      {orientation === 'horizontal' ? (
        <div className="flex flex-1 justify-end">{control}</div>
      ) : (
        control
      )}
      {error !== undefined && <FieldError>{error}</FieldError>}
    </Field>
  )
}

export function StepHeading({
  title,
  description,
}: {
  title: string
  description: string
}): React.JSX.Element {
  return (
    <div className="flex flex-col gap-1.5" aria-live="polite">
      <h2 className="text-xl font-semibold tracking-tight text-balance text-foreground">{title}</h2>
      <p className="type-label text-pretty">{description}</p>
    </div>
  )
}

export function Fact({
  icon: Glyph,
  title,
  file,
  children,
}: {
  icon: typeof Clock
  title: string
  file?: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <FramePanel>
      <div className="flex items-start gap-3">
        <IconTile size="sm">
          <Glyph className="size-3.5" />
        </IconTile>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium">{title}</span>
            {file !== undefined && <Badge variant="secondary">{file}</Badge>}
          </div>
          <p className="type-caption text-pretty">{children}</p>
        </div>
      </div>
    </FramePanel>
  )
}

export function Labelled({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div role="group" aria-label={label} className="flex flex-col gap-1">
      <span className="type-caption">{label}</span>
      {children}
    </div>
  )
}
