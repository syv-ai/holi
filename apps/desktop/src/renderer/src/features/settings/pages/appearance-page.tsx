/** Appearance: how this machine's window looks (theme, glass). */
import { VAULT_SETTING_DEFAULTS, type ColorScheme, type WindowGlass } from '@holi/shared'
import { Switch } from '@/components/ui/switch'
import { COLOR_SCHEMES } from '@/state/color-scheme'
import { isMac } from '@/lib/platform'
import { BlendIcon, SquareDashedIcon, SquareIcon } from 'lucide-react'
import { Segmented, SettingsGroup, SettingsFieldRow, type Choice } from '../settings-kit'
import { useVaultSettings } from '../use-vault-settings'

const THEMES: readonly Choice<ColorScheme>[] = COLOR_SCHEMES.map(
  ({ value, label, icon: Glyph }) => ({
    value,
    label,
    icon: <Glyph aria-hidden="true" />,
  }),
)

const GLASSES: readonly Choice<WindowGlass>[] = [
  {
    value: 'clear',
    label: 'Clear',
    icon: <SquareDashedIcon aria-hidden="true" />,
  },
  {
    value: 'frosted',
    label: 'Frosted',
    icon: <BlendIcon aria-hidden="true" />,
  },
  { value: 'solid', label: 'Solid', icon: <SquareIcon aria-hidden="true" /> },
]

export function AppearancePage() {
  const { resolved, write } = useVaultSettings()
  const scheme = resolved?.colorScheme ?? VAULT_SETTING_DEFAULTS.colorScheme
  const glass = resolved?.windowGlass ?? VAULT_SETTING_DEFAULTS.windowGlass

  return (
    <SettingsGroup
      title="Window"
      description="The vault’s appearance defaults and your choices on this machine."
    >
      <SettingsFieldRow
        settingKey="colorScheme"
        title="Theme"
        description="Light, dark, or whatever your system is set to."
      >
        <Segmented
          label="Theme"
          value={scheme}
          choices={THEMES}
          onChange={(next) => void write('colorScheme', next)}
        />
      </SettingsFieldRow>
      {/* The window is glass only on a Mac. */}
      {isMac() ? (
        <SettingsFieldRow
          settingKey="windowGlass"
          title="Transparency"
          description="How much of the desktop shows through the window."
        >
          <Segmented
            label="Transparency"
            value={glass}
            choices={GLASSES}
            onChange={(next) => void write('windowGlass', next)}
          />
        </SettingsFieldRow>
      ) : null}
      <SettingsFieldRow
        settingKey="gridArcade"
        title="Arcade on the New tab"
        description="Your Holis play a small game behind an empty tab: they file papers in the outbox, and you can take over with the arrow keys."
        htmlFor="settings-grid-arcade"
      >
        <Switch
          id="settings-grid-arcade"
          disabled={resolved === null}
          checked={resolved?.gridArcade ?? true}
          onCheckedChange={(on) => void write('gridArcade', on)}
        />
      </SettingsFieldRow>
      <SettingsFieldRow
        settingKey="confirmCloseSplitTabs"
        title="Confirm before closing split tabs"
        description="Ask before closing a tab entry that contains multiple views, including when closing other tabs or all tabs."
        htmlFor="settings-confirm-close-split-tabs"
      >
        <Switch
          id="settings-confirm-close-split-tabs"
          disabled={resolved === null}
          checked={resolved?.confirmCloseSplitTabs ?? VAULT_SETTING_DEFAULTS.confirmCloseSplitTabs}
          onCheckedChange={(on) => void write('confirmCloseSplitTabs', on)}
        />
      </SettingsFieldRow>
      <SettingsFieldRow
        settingKey="foldSidebarForApps"
        title="Fold the sidebar when an app opens"
        description="An app in front (Mail, Calendar, Meetings) folds the files sidebar to its rail, and leaving gives it back. ⌘B opens it either way."
        htmlFor="settings-fold-sidebar"
      >
        <Switch
          id="settings-fold-sidebar"
          disabled={resolved === null}
          checked={resolved?.foldSidebarForApps ?? VAULT_SETTING_DEFAULTS.foldSidebarForApps}
          onCheckedChange={(on) => void write('foldSidebarForApps', on)}
        />
      </SettingsFieldRow>
    </SettingsGroup>
  )
}
