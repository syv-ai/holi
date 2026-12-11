import { type ReactNode } from 'react'
import { useAtom, type PrimitiveAtom } from 'jotai'
import { ListFilterIcon, SearchIcon, XIcon } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { Filters } from '@/components/ui/filters/filters'
import { type FilterOperatorLabels } from '@/components/ui/filters/filters-operators'
import { countFilterRules, createFilterQuery } from '@/components/ui/filters/filters-query'
import {
  type FilterField,
  type FilterQuery,
  type FilterValueDisplayContext,
} from '@/components/ui/filters/filters-types'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@/components/ui/input-group'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/cn'
import { VimFieldMode } from '@/composites/vim-field-mode'
import { useVimField } from '@/hooks/use-vim-field'

export const FACE_MENU =
  '[&_[data-slot=filter-menu-icon]]:text-foreground [&_[data-slot=filter-menu-icon]+span]:sr-only'

export const BADGE_MENU = `${FACE_MENU} [&_[role=option]]:min-h-8`

function FirstFacePlus({
  values,
  face,
  empty,
}: {
  values: string[]
  face: (value: string) => ReactNode
  empty: string
}) {
  const [first] = values
  if (first === undefined) return <>{empty}</>
  return (
    <span className="flex min-w-0 items-center gap-1">
      <span className="flex min-w-0">{face(first)}</span>
      {values.length > 1 ? (
        <Badge variant="secondary" className="shrink-0 tabular-nums">
          +{values.length - 1}
        </Badge>
      ) : null}
    </span>
  )
}

export const faceValue = (face: (value: string) => ReactNode, empty: string) =>
  function FaceValue({ values }: FilterValueDisplayContext) {
    return <FirstFacePlus values={values.map(String)} face={face} empty={empty} />
  }

const COMPACT_OPERATORS: FilterOperatorLabels = {
  is_not: 'is not',
  is_any_of: 'any of',
  is_none_of: 'none of',
  not_contains: 'excludes',
  starts_with: 'starts with',
  empty: 'empty',
  not_empty: 'not empty',
}

export function LogSearch({
  searchAtom,
  queryAtom,
  fields,
  placeholder,
  label,
}: {
  searchAtom: PrimitiveAtom<string>
  queryAtom: PrimitiveAtom<FilterQuery>
  fields: FilterField[]
  placeholder: string
  label: string
}) {
  const [search, setSearch] = useAtom(searchAtom)
  const [query, setQuery] = useAtom(queryAtom)
  const count = countFilterRules(query)
  const rules = `${count} ${count === 1 ? 'filter' : 'filters'}`
  const searchVim = useVimField('log-search', search)

  return (
    <div className="flex items-center gap-2">
      <VimFieldMode mode={searchVim.vimFieldMode} />
      <InputGroup className="w-72">
        <InputGroupAddon>
          <SearchIcon aria-hidden="true" />
        </InputGroupAddon>
        <InputGroupInput
          {...searchVim.vimFieldProps}
          type="search"
          placeholder={placeholder}
          aria-label={label}
          spellCheck={false}
          autoComplete="off"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && search !== '') {
              e.preventDefault()
              setSearch('')
            }
          }}
        />
        <InputGroupAddon align="inline-end">
          {count > 0 ? (
            <>
              <Badge
                variant="default"
                radius="full"
                className="tabular-nums"
                aria-label={`${rules} applied`}
              >
                {count}
              </Badge>
              <InputGroupButton
                size="icon-xs"
                aria-label="Clear filters"
                onClick={() => setQuery(createFilterQuery())}
              >
                <XIcon aria-hidden="true" />
              </InputGroupButton>
            </>
          ) : null}
          <Popover>
            <PopoverTrigger asChild>
              <InputGroupButton
                size="icon-xs"
                aria-label={count > 0 ? `Filter, ${rules}` : 'Filter'}
                className={cn(count > 0 && 'text-foreground')}
              >
                <ListFilterIcon aria-hidden="true" />
              </InputGroupButton>
            </PopoverTrigger>
            {}
            <PopoverContent
              align="end"
              aria-label="Filters"
              size="2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <Filters
                fields={fields}
                query={query}
                onQueryChange={setQuery}
                variant="advanced"
                advancedMode="inline"
                size="sm"
                operatorLabels={COMPACT_OPERATORS}
              />
            </PopoverContent>
          </Popover>
        </InputGroupAddon>
      </InputGroup>
    </div>
  )
}
