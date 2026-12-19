import { systemPreferences } from 'electron'

const PRESS_AND_HOLD = 'ApplePressAndHoldEnabled'

export function followVimKeyRepeat(vim: boolean): void {
  if (process.platform !== 'darwin') return
  if (vim) systemPreferences.setUserDefault(PRESS_AND_HOLD, 'boolean', false)
  else systemPreferences.removeUserDefault(PRESS_AND_HOLD)
}
