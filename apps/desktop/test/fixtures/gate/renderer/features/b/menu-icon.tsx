// FIXTURE — must fail twice: an icon in a menu row, by any name (rule:
// no-restricted-syntax). The avatar and the shortcut are the row's content and pass.
const DropdownMenuItem = (props: { children: React.ReactNode }) => props.children
const DropdownMenuShortcut = () => null
const VaultAvatar = () => null
const Pencil = () => null
const command = { icon: () => null }

export const MenuIcon = (): React.JSX.Element => (
  <>
    <DropdownMenuItem>
      <Pencil />
      Rename
      <DropdownMenuShortcut />
    </DropdownMenuItem>
    <DropdownMenuItem>
      <command.icon />
      Improve writing
    </DropdownMenuItem>
    <DropdownMenuItem>
      <VaultAvatar />
      Notes
    </DropdownMenuItem>
  </>
)
