import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { ReleaseNotes, ReleaseNotesLink } from '@/composites/release-notes'
import { useReleaseNotes } from '@/hooks/use-release-notes'
import { SettingsFieldRow } from '../settings-kit'
import { useSettingsVisible } from '../settings-visibility'

export function ReleaseNotesRow({ version, title }: { version: string; title: string }) {
  const [open, setOpen] = useState(false)
  const visible = useSettingsVisible()
  useEffect(() => {
    if (!visible) setOpen(false)
  }, [visible])
  const shown = visible && open
  const { answer, retry } = useReleaseNotes(version, shown)

  return (
    <SettingsFieldRow title={title}>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        Release notes
      </Button>
      <Dialog open={shown} onOpenChange={setOpen}>
        <DialogContent size="lg">
          <DialogHeader>
            <DialogTitle>Holi {version}</DialogTitle>
            <DialogDescription>
              {answer?.kind === 'found' ? answer.notes.name : 'Release notes'}
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            <ReleaseNotes answer={answer} onRetry={retry} />
            <div>
              <ReleaseNotesLink answer={answer} />
            </div>
          </DialogBody>
        </DialogContent>
      </Dialog>
    </SettingsFieldRow>
  )
}
