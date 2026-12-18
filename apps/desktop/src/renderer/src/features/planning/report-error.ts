import { toast } from 'sonner'

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export const reportError = (what: string) => (err: unknown) => {
  toast.error(what, { description: message(err) })
}
