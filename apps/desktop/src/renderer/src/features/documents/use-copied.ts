import { useEffect, useRef, useState } from 'react'
import { toast } from '@/lib/toast'

const COPIED_MS = 1600

export function useCopied<TKey extends string>(): {
  copied: TKey | null
  copy: (key: TKey, value: string | null | undefined) => Promise<void>
} {
  const [copied, setCopied] = useState<TKey | null>(null)
  const timer = useRef<number | undefined>(undefined)

  useEffect(() => () => window.clearTimeout(timer.current), [])

  async function copy(key: TKey, value: string | null | undefined) {
    if (value === undefined || value === null) return
    try {
      await navigator.clipboard.writeText(value)
    } catch {
      toast.error('Copy failed', {
        description: 'The clipboard could not be written.',
      })
      return
    }
    setCopied(key)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setCopied(null), COPIED_MS)
  }

  return { copied, copy }
}
