export type TabSwitch = { order: readonly string[]; at: number; pinned?: boolean } | null

export type TabSwitchEvent =
  | {
      kind: 'step'
      step: 1 | -1
      held: boolean
      order: readonly string[]
      active: string | null
    }
  | { kind: 'release'; order: readonly string[] }
  | { kind: 'open'; order: readonly string[]; active: string | null }
  | { kind: 'commit'; order: readonly string[] }
  | { kind: 'cancel' }
  | { kind: 'choose'; id: string; order: readonly string[] }

export interface TabSwitchResult {
  state: TabSwitch
  select?: string
}

export function tabSwitch(state: TabSwitch, event: TabSwitchEvent): TabSwitchResult {
  switch (event.kind) {
    case 'step': {
      if (state !== null) {
        const n = state.order.length
        return { state: { ...state, at: (state.at + event.step + n) % n } }
      }
      const { order, active, step } = event
      const n = order.length
      if (n === 0) return { state: null }
      const current = active === null ? -1 : order.indexOf(active)
      const from = current < 0 ? (step > 0 ? -1 : 0) : current
      const at = (from + step + n) % n
      if (at === current) return { state: null }
      if (!event.held) return { state: null, select: order[at]! }
      return { state: { order, at } }
    }
    case 'release':
      return state === null || state.pinned === true
        ? { state }
        : still(event.order, state.order[state.at]!)
    case 'open': {
      const { order, active } = event
      if (order.length === 0) return { state: null }
      const current = active === null ? -1 : order.indexOf(active)
      return { state: { order, at: (current + 1) % order.length, pinned: true } }
    }
    case 'commit':
      return state === null ? { state } : still(event.order, state.order[state.at]!)
    case 'cancel':
      return { state: null }
    case 'choose':
      return still(event.order, event.id)
  }
}

function still(order: readonly string[], id: string): TabSwitchResult {
  return order.includes(id) ? { state: null, select: id } : { state: null }
}
