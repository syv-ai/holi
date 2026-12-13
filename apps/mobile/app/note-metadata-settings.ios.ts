import { flush, getString, remove, setString } from '@nativescript/core/application-settings'
import { createConfirmedSettings } from './confirmed-settings'

export const noteMetadataSettings = createConfirmedSettings({
  get: (key) => getString(key),
  set: (key, value) => setString(key, value),
  remove: (key) => remove(key),
  flush,
})
