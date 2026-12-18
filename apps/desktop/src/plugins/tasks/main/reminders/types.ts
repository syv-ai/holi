export interface ReminderFire {
  remote: string
  path: string
  title: string
  fireAt: string
  due?: string
  overdue?: true
}

export interface RemindersEvent {
  fires: ReminderFire[]
  coalesced: boolean
  firedAt: string
}
