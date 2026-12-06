import { createContext } from 'react'
import type { SettingTarget } from '@holi/shared'

export const SettingsLayerContext = createContext<SettingTarget | null>(null)
