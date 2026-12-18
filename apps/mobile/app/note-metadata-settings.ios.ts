import { flush, getString, remove, setString } from '@nativescript/core/application-settings'
import { createConfirmedSettings } from './confirmed-settings'

export const noteMetadataSettings = createConfirmedSettings({
  get: (key) => getString(key),
  set: (key, value) => setString(key, value),
  remove: (key) => remove(key),
  flush,
  keys: () => {
    const keys = NSUserDefaults.standardUserDefaults.dictionaryRepresentation().allKeys
    return Array.from({ length: Number(keys.count) }, (_, index) =>
      String(keys.objectAtIndex(index)),
    )
  },
})
