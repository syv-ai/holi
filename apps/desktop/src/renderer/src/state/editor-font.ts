import { useAtomValue } from 'jotai'
import { useEffect } from 'react'
import { EDITOR_FONT_STACKS, VAULT_SETTING_DEFAULTS } from '@holi/shared'
import { vaultSettingsAtom } from './settings'

/** @public */
export const EDITOR_FONT_VAR = '--editor-font'

export function useEditorFont(): void {
  const cached = useAtomValue(vaultSettingsAtom)
  const font = cached?.settings.editorFont ?? VAULT_SETTING_DEFAULTS.editorFont

  useEffect(() => {
    document.documentElement.style.setProperty(EDITOR_FONT_VAR, EDITOR_FONT_STACKS[font])
  }, [font])
}
