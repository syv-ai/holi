/**
 * The one mount for dialogs asked for through the registry (`state/dialogs.ts`):
 * a plugin's dialog, drawn in the stock `Dialog` at the size it asked for.
 * The plugin draws everything inside: its header, body and footer (the ✕ shows
 * only when it draws no footer).
 */
import { useAtomValue, useSetAtom } from 'jotai'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { closeDialogAtom, shownDialogAtom } from '@/state/dialogs'

export function DialogHost(): React.JSX.Element | null {
  const dialog = useAtomValue(shownDialogAtom)
  const close = useSetAtom(closeDialogAtom)
  if (dialog?.id !== 'plugin') return null
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <DialogContent size={dialog.size} aria-describedby={undefined}>
        {dialog.render(() => close())}
      </DialogContent>
    </Dialog>
  )
}
