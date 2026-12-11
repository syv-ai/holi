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
