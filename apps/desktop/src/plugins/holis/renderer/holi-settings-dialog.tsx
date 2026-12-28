/**
 * After MonoCode's `MonoSettingsDialog` and `MonoFilePages` (MIT, Copyright (c) 2026
 * Nick; see NOTICE.md).
 */
import { useAtomValue, useSetAtom } from 'jotai'
import { Settings, Sparkles, StickyNote } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { activeRemoteAtom } from '@/plugin-api'
import { holiSettingsAtom, holisAtom, type SettingsSection } from './state'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { General } from './holi-settings-general'
import { Soul } from './holi-settings-soul'
import { Memory } from './holi-settings-memory'

const SECTIONS: { id: SettingsSection; label: string; icon: typeof Settings }[] = [
  { id: 'general', label: 'General', icon: Settings },
  { id: 'soul', label: 'Soul', icon: Sparkles },
  { id: 'memory', label: 'Memory', icon: StickyNote },
]

export function HoliSettingsDialog(): React.JSX.Element | null {
  const pending = useRef<Promise<boolean> | null>(null)
  const open = useAtomValue(holiSettingsAtom)
  const setOpen = useSetAtom(holiSettingsAtom)
  const holis = useAtomValue(holisAtom)
  const [error, setError] = useState<string | null>(null)
  const activeRemote = useAtomValue(activeRemoteAtom)
  const holi = open === null ? undefined : holis.find((h) => h.path === open.path)
  useEffect(() => {
    if (open !== null && (activeRemote !== open.remote || holi === undefined)) {
      setError(null)
      setOpen(null)
    }
  }, [activeRemote, holi, open, setOpen])
  useEffect(() => {
    pending.current = null
  }, [open?.remote, open?.path])
  if (open === null || activeRemote !== open.remote || holi === undefined) return null

  return (
    <Dialog
      open
      onOpenChange={async (next) => {
        if (next) return
        const saving = pending.current
        if (saving !== null) {
          const saved = await saving
          if (pending.current !== saving) return
          pending.current = null
          if (!saved) {
            setError('Your edits were not saved. Close again to discard them.')
            setOpen({ ...open, section: 'general' })
            return
          }
        }
        setError(null)
        setOpen(null)
      }}
    >
      <DialogContent size="nav" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{holi.name} settings</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <div className="flex min-h-0 flex-1 gap-6">
            <nav aria-label="Settings" className="flex w-40 shrink-0 flex-col gap-0.5">
              {SECTIONS.map((s) => (
                <Button
                  key={s.id}
                  variant="ghost"
                  className="justify-start text-nav font-medium text-muted-foreground hover:bg-foreground/5 hover:text-foreground aria-[current=page]:bg-foreground/10 aria-[current=page]:text-foreground"
                  aria-current={open.section === s.id ? 'page' : undefined}
                  onClick={() => setOpen({ remote: open.remote, path: holi.path, section: s.id })}
                >
                  <s.icon className="size-3.5" />
                  {s.label}
                </Button>
              ))}
            </nav>
            <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain pe-1">
              {error !== null && (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              )}
              <div hidden={open.section !== 'general'}>
                <General
                  key={holi.path}
                  holi={holi}
                  onSaving={(saving) => {
                    pending.current = saving
                    setError(null)
                  }}
                />
              </div>
              <div hidden={open.section !== 'soul'} className="min-h-0 flex-1">
                <Soul holi={holi} onError={setError} />
              </div>
              <div hidden={open.section !== 'memory'} className="min-h-0 flex-1">
                <Memory holi={holi} onError={setError} />
              </div>
            </div>
          </div>
        </DialogBody>
      </DialogContent>
    </Dialog>
  )
}
