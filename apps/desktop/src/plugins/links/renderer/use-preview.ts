import { useAtomValue } from 'jotai'
import { useEffect, useState } from 'react'
import { activeRemoteAtom } from '@/plugin-api'
import { linksCap } from './links-cap'
import type { LinkPreview } from '../shared/preview'

const asked = new Map<string, Promise<LinkPreview>>()

function previewOf(remote: string | null, url: string): Promise<LinkPreview> {
  const key = `${remote}\n${url}`
  const known = asked.get(key)
  if (known !== undefined) return known
  const next: Promise<LinkPreview> =
    remote === null
      ? Promise.resolve({ url })
      : linksCap.preview(remote, { url }).catch((): LinkPreview => ({ url }))
  asked.set(key, next)
  void next.then((p) => {
    if (p.title === undefined && asked.get(key) === next) asked.delete(key)
  })
  return next
}

export function usePreview(url: string): LinkPreview | null {
  const remote = useAtomValue(activeRemoteAtom)
  const [preview, setPreview] = useState<LinkPreview | null>(null)
  useEffect(() => {
    let live = true
    setPreview(null)
    void previewOf(remote, url).then((p) => {
      if (live) setPreview(p)
    })
    return () => {
      live = false
    }
  }, [remote, url])
  return preview
}
