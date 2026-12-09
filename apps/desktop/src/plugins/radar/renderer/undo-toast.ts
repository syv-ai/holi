/**
 * A change the person made said in a toast, with Undo while Radar can take
 * it back (docs/features/radar.md, Receipts): the change made with `by`
 * leaves a receipt, the newest for its item is read back (`radar.log`), and
 * Undo is `radar.undo` on it. Radar's own close of merged work leaves one
 * too (`by: 'radar'`), said the same way when its return is opened, from
 * further back (`lookBack`).
 */
import { useAtomValue, useSetAtom } from 'jotai'
import { toast } from 'sonner'
import { activeRemoteAtom } from '@/plugin-api'
import { radarCap } from './radar-cap'
import { message, radarAtom } from './state'

/** Receipts read back to find the change's own. */
const LOOK_BACK = 5

export function useUndoToast(): (
  said: string,
  itemId: string,
  title: string,
  lookBack?: number,
) => Promise<void> {
  const remote = useAtomValue(activeRemoteAtom)
  const setRadar = useSetAtom(radarAtom)
  return async (said, itemId, title, lookBack = LOOK_BACK) => {
    if (remote === null) return
    const receipt = await radarCap
      .log(remote, { limit: lookBack })
      .then((r) => r?.entries.find((e) => e.itemId === itemId))
      .catch(() => undefined)
    const undoable = receipt !== undefined && receipt.undoable && receipt.undone !== true
    toast(said, {
      description: title,
      ...(undoable
        ? {
            action: {
              label: 'Undo',
              onClick: () =>
                void radarCap
                  .undo(remote, { id: receipt.id })
                  .then(() => radarCap.state(remote))
                  .then(setRadar, (e: unknown) => toast(`Could not undo it: ${message(e)}`)),
            },
          }
        : {}),
    })
  }
}
