import { VAULT_SETTING_DEFAULTS, type ColorScheme, type WindowGlass } from '@holi/shared'
import { Switch } from '@/components/ui/switch'
import { COLOR_SCHEMES } from '@/state/color-scheme'
import { isMac } from '@/lib/platform'
import { BlendIcon, SquareDashedIcon, SquareIcon } from 'lucide-react'
import { Segmented, SettingsGroup, SettingsFieldRow, type Choice } from '../settings-kit'
import { useVaultSettings } from '../use-vault-settings'
import { useAtom } from 'jotai'
import { appsDestinationVisibleAtom, boardDestinationVisibleAtom } from '@/state/navigation-rail'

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
  const [showBoard, setShowBoard] = useAtom(boardDestinationVisibleAtom)
  const [showApps, setShowApps] = useAtom(appsDestinationVisibleAtom)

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
      {}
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
        title="Show Board in navigation"
        description="Keep Board available from navigation without changing task features."
        htmlFor="settings-board-destination-visible"
      >
        <Switch
          id="settings-board-destination-visible"
          checked={showBoard}
          onCheckedChange={setShowBoard}
        />
      </SettingsFieldRow>
      <SettingsFieldRow
        title="Show Apps in navigation"
        description="Keep the Apps launcher available from navigation."
        htmlFor="settings-apps-destination-visible"
      >
        <Switch
          id="settings-apps-destination-visible"
          checked={showApps}
          onCheckedChange={setShowApps}
        />
      </SettingsFieldRow>
      <SettingsFieldRow
        settingKey="navigationRail"
        title="Navigation in a rail"
        description="Front page, the apps and your profile move from the foot of the sidebar into a rail beside it. Folding the sidebar leaves the rail."
        htmlFor="settings-navigation-rail"
      >
        <Switch
          id="settings-navigation-rail"
          disabled={resolved === null}
          checked={resolved?.navigationRail ?? VAULT_SETTING_DEFAULTS.navigationRail}
          onCheckedChange={(on) => void write('navigationRail', on)}
        />
      </SettingsFieldRow>
    </SettingsGroup>
  )
}
