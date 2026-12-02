/**
 * A document's frontmatter above its text, in the same Properties section a
 * task's fields sit in (docs/features/frontmatter.md).
 *
 * A note's frontmatter is rows: every key its schema names (`tags`), set or
 * not, then every other key the file has. A list of strings is chips picked
 * from a list, anything else plain text; a nested map or a mixed list is
 * shown and edited as YAML. Below the rows a property can be added, and the
 * whole block seen as YAML. A file whose frontmatter is not ours to draw as
 * rows (`frontmatterSchema` is null: a skill, the agent surface) or is not a
 * mapping shows the YAML itself, open from the start.
 *
 * Nothing is written until a value is given. Every write is one edit of the
 * YAML through `editYamlMapping`, which keeps comments, key order and every
 * key the rows do not understand; the YAML editor writes back what was typed.
 * `onEdit` applies it to the document's frontmatter as it is when the write
 * runs, and the document saves it with the body.
 */
import { useState, type KeyboardEvent } from 'react'
import {
  addableKey,
  editYamlMapping,
  fieldList,
  frontmatterRows,
  frontmatterSchema,
  headYaml,
  isFieldSet,
  isRowEditable,
  readYamlMapping,
  scalarFromText,
  type FieldSpec,
} from '@holi/shared'
import { useAtomValue } from 'jotai'
import { PlusIcon } from 'lucide-react'
import { toast } from 'sonner'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Textarea } from '@/components/ui/textarea'
import { PropertiesSection, PropertyRow } from '@/composites/properties-section'
import { VimFieldMode } from '@/composites/vim-field-mode'
import { useVimField } from '@/hooks/use-vim-field'
import { PickList } from '@/features/planning/task-fields'
import { flushAllBuffers } from '@/lib/buffer-registry'
import { taskTagsAtom } from '@/state/tasks'

import { FrontmatterYaml } from './frontmatter-yaml'

/** An edit of the frontmatter's YAML (`''` when the file has none). */
export type FrontmatterEdit = (yaml: string) => string

export function DocumentFrontmatter({
  path,
  head,
  onEdit,
  className,
}: {
  path: string
  /** The document's head: its frontmatter fence and what follows it. */
  head: string
  onEdit: (edit: FrontmatterEdit) => Promise<void>
  className?: string
}) {
  const yaml = headYaml(head)
  const schema = frontmatterSchema(path)
  const values = yaml === null ? {} : readYamlMapping(yaml)
  // Where the frontmatter is the point (a skill's name and description), it
  // starts open; a note's starts folded.
  const [open, setOpen] = useState(schema === null)
  const [asYaml, setAsYaml] = useState(false)
  /** The last write failed; the toast said why. Cleared by one that lands. */
  const [failed, setFailed] = useState(false)
  /** The YAML being typed does not parse, so it is held. */
  const [invalid, setInvalid] = useState(false)

  // A file with no frontmatter and no rows to offer has nothing to show.
  if (schema === null && yaml === null) return null

  const write = async (edit: FrontmatterEdit) => {
    try {
      await onEdit(edit)
      setFailed(false)
    } catch (err) {
      setFailed(true)
      toast.error('The properties could not be saved', {
        description: err instanceof Error ? err.message : String(err),
      })
      throw err
    }
  }
  const set = (key: string, value: unknown) =>
    void write((current) => editYamlMapping(current, { [key]: value })).catch(() => undefined)

  const rows = schema !== null && values !== null && !asYaml
  return (
    <div className={className}>
      <PropertiesSection open={open} onOpenChange={setOpen} failed={failed || invalid}>
        {rows ? (
          <FrontmatterRows
            schema={schema}
            values={values}
            onSet={set}
            onYaml={() => setAsYaml(true)}
          />
        ) : (
          <div className="flex flex-col gap-2">
            <FrontmatterYaml
              yaml={yaml ?? ''}
              onCommit={(text) => write(() => text)}
              onValidChange={setInvalid}
            />
            {schema !== null && values !== null && !invalid ? (
              <div className="-mx-2 flex">
                <Button
                  type="button"
                  variant="quiet"
                  size="sm"
                  onClick={() =>
                    void flushAllBuffers()
                      .then(() => setAsYaml(false))
                      .catch(() => undefined)
                  }
                >
                  Show as properties
                </Button>
              </div>
            ) : null}
          </div>
        )}
      </PropertiesSection>
    </div>
  )
}

function FrontmatterRows({
  schema,
  values,
  onSet,
  onYaml,
}: {
  schema: readonly FieldSpec[]
  values: Record<string, unknown>
  onSet: (key: string, value: unknown) => void
  onYaml: () => void
}) {
  const named = new Set(schema.map((field) => field.key))
  const keys = Object.keys(values)
  return (
    <div className="flex flex-col gap-1">
      {/* A row's tint reaches past the text's edge, and its words sit on it. */}
      <div role="group" aria-label="Properties" className="-mx-2 flex flex-col">
        {frontmatterRows(schema, keys).map((field) => {
          const value = values[field.key]
          // A schema key emptied is unset and its row stays; any other key
          // keeps the empty value typed, until it is removed.
          const unset = named.has(field.key)
          if (!isRowEditable(value)) {
            return (
              <PropertyRow
                key={field.key}
                label={field.key}
                set
                aria-label={`${field.key}: edit as YAML`}
                onClick={onYaml}
              >
                {JSON.stringify(value)}
              </PropertyRow>
            )
          }
          if (field.kind.kind === 'list' || field.kind.kind === 'people' || Array.isArray(value)) {
            return (
              <ListRow
                key={field.key}
                name={field.key}
                value={fieldList(value)}
                onChange={(next) => onSet(field.key, next.length > 0 || !unset ? next : undefined)}
              />
            )
          }
          return (
            <TextRow
              key={field.key}
              name={field.key}
              value={value}
              onChange={(text) =>
                onSet(
                  field.key,
                  text.trim() === '' && unset ? undefined : scalarFromText(text, value),
                )
              }
              onRemove={() => onSet(field.key, undefined)}
            />
          )
        })}
      </div>
      <div className="-mx-2 flex gap-1">
        <AddProperty keys={keys} schema={schema} onAdd={onSet} />
        <Button type="button" variant="quiet" size="sm" onClick={onYaml}>
          Edit as YAML
        </Button>
      </div>
    </div>
  )
}

/** A list of short strings as chips; a note's tags suggest the tags tasks use. */
function ListRow({
  name,
  value,
  onChange,
}: {
  name: string
  value: string[]
  onChange: (next: string[]) => void
}) {
  const [query, setQuery] = useState('')
  const taskTags = useAtomValue(taskTagsAtom)
  const options = [...new Set([...(name === 'tags' ? taskTags : []), ...value])]
  return (
    <Popover>
      <PopoverTrigger asChild>
        <PropertyRow
          label={name}
          set={value.length > 0}
          aria-label={value.length > 0 ? `${name}: ${value.join(', ')}` : name}
        >
          {value.map((item) => (
            <Badge key={item} variant="secondary" radius="full">
              {item}
            </Badge>
          ))}
        </PropertyRow>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64">
        <PickList
          query={query}
          setQuery={setQuery}
          placeholder={`Find or add ${name}…`}
          options={options}
          selected={value}
          multiple
          onPick={(item) =>
            onChange(value.includes(item) ? value.filter((v) => v !== item) : [...value, item])
          }
        />
      </PopoverContent>
    </Popover>
  )
}

/** A scalar as text. A value written over several lines is edited over several. */
function TextRow({
  name,
  value,
  onChange,
  onRemove,
}: {
  name: string
  value: unknown
  onChange: (text: string) => void
  onRemove: () => void
}) {
  const text = value === undefined || value === null ? '' : String(value)
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(text)
  const vim = useVimField(`frontmatter-${name}`, draft)
  const multiline = text.includes('\n')
  const commit = () => {
    if (draft !== text) onChange(draft)
    setOpen(false)
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && (!multiline || event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      commit()
    }
  }
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) setDraft(text)
        setOpen(next)
      }}
    >
      <PopoverTrigger asChild>
        <PropertyRow
          label={name}
          set={isFieldSet(value)}
          aria-label={isFieldSet(value) ? `${name}: ${text}` : name}
        >
          {text}
        </PropertyRow>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72">
        <div className="flex flex-col gap-2" onKeyDown={onKeyDown}>
          {multiline ? (
            <Textarea
              autoFocus
              aria-label={name}
              value={draft}
              {...vim.vimFieldProps}
              onChange={(event) => setDraft(event.target.value)}
            />
          ) : (
            <Input
              autoFocus
              aria-label={name}
              value={draft}
              {...vim.vimFieldProps}
              onChange={(event) => setDraft(event.target.value)}
            />
          )}
          <VimFieldMode mode={vim.vimFieldMode} />
          <div className="flex justify-between gap-2">
            {isFieldSet(value) ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  onRemove()
                  setOpen(false)
                }}
              >
                Remove
              </Button>
            ) : (
              <span />
            )}
            <Button type="button" variant="secondary" size="sm" onClick={commit}>
              Save
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}

/** A new key and its value. Schema keys have rows already, so they are refused,
 *  as are keys already here, YAML syntax and empty values (`addableKey`). */
function AddProperty({
  keys,
  schema,
  onAdd,
}: {
  keys: readonly string[]
  schema: readonly FieldSpec[]
  onAdd: (key: string, value: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [value, setValue] = useState('')
  const key = addableKey(name, keys, schema)
  const nameBad = name.trim() !== '' && key === null
  const ready = key !== null && value.trim() !== ''
  const add = () => {
    if (key === null || !ready) return
    onAdd(key, value)
    setOpen(false)
  }
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setName('')
          setValue('')
        }
        setOpen(next)
      }}
    >
      <PopoverTrigger asChild>
        <Button type="button" variant="quiet" size="sm">
          <PlusIcon data-icon="inline-start" aria-hidden="true" />
          Add property
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72">
        <div
          className="flex flex-col gap-2"
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              add()
            }
          }}
        >
          <Input
            autoFocus
            aria-label="Property name"
            aria-invalid={nameBad}
            placeholder="Name"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <Input
            aria-label="Property value"
            placeholder="Value"
            value={value}
            onChange={(event) => setValue(event.target.value)}
          />
          {nameBad ? (
            <p className="type-caption">
              A plain name with no colon, not one this note already has.
            </p>
          ) : null}
          <div className="flex justify-end">
            <Button type="button" variant="secondary" size="sm" disabled={!ready} onClick={add}>
              Add
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}
