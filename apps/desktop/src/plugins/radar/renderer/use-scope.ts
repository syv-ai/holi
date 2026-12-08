/**
 * The chosen scope as the window reads it (docs/features/radar.md, Focus):
 * the choice (`scopeAtom`) while it still exists, else everything; its
 * title and kind for the briefs; and whether something placed in a scope
 * shows under it.
 */
import { useAtomValue } from 'jotai'
import { useMemo } from 'react'
import { inScope, knownScope, scopeOfItem, scopesOf, type Scope } from '../shared/scopes'
import type { ScopeId } from '../shared/receipts'
import { radarAtom, scopeAtom } from './state'

const EVERYTHING: Scope = { id: 'all', title: 'Everything', kind: 'all', ball: 'none', count: 0 }

export interface ChosenScope {
  /** Every scope, Everything first; empty before Radar is loaded. */
  scopes: readonly Scope[]
  /** The chosen one. */
  scope: Scope
  /** Whether something placed in `place` shows under the chosen scope;
   *  everything shows under Everything, placed or not. */
  shows: (place: ScopeId | undefined) => boolean
  /** The scope an item belongs to: its case, its project, or Everything. */
  placeOf: (itemId: string) => ScopeId
}

export function useScope(): ChosenScope {
  const radar = useAtomValue(radarAtom)
  const chosen = useAtomValue(scopeAtom)
  return useMemo(() => {
    const scopes = radar === null ? [] : scopesOf(radar)
    const id = knownScope(scopes, chosen)
    const scope = scopes.find((s) => s.id === id) ?? EVERYTHING
    return {
      scopes,
      scope,
      shows: (place) =>
        scope.id === 'all' || (place !== undefined && inScope(scopes, place, scope.id)),
      placeOf: (itemId) => (radar === null ? 'all' : scopeOfItem(radar, itemId)),
    }
  }, [radar, chosen])
}
