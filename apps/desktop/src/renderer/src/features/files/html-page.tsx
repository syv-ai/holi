import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useAtomValue } from 'jotai'
import { sessionAtom } from '@/state/session'
import { activeRemoteAtom, activeRemoteRevisionValueAtom } from '@/state/vaults'
import { registerBuffer } from '@/lib/buffer-registry'
import { trpc } from '@/lib/trpc'
import { basename } from '@/lib/tree-paths'
import { useDisplayedRevision } from '@/hooks/use-displayed-revision'

export function HtmlPage({
  path,
  version,
  remote,
  displayed,
}: {
  path: string
  version: string | undefined
  remote: string | null
  displayed: boolean
}) {
  const [publication, setPublication] = useState<{ nonce: string; url: string } | null>(null)
  const [fingerprint, setFingerprint] = useState<string | null>(null)
  const generation = useRef(0)
  const publicationRef = useRef<{ nonce: string; url: string } | null>(null)
  const fingerprintRef = useRef<string | null>(null)
  const [locked, setLocked] = useState(false)
  const lockedRef = useRef(false)
  const session = useAtomValue(sessionAtom)
  const activeRemote = useAtomValue(activeRemoteAtom)
  const revision = useAtomValue(activeRemoteRevisionValueAtom)
  fingerprintRef.current = fingerprint

  useLayoutEffect(() => {
    const request = ++generation.current
    let live = true
    let nonce: string | null = null
    publicationRef.current = null
    setPublication(null)
    setFingerprint(null)
    if (!displayed || remote === null || activeRemote !== remote || session === null) return
    trpc.htmlPages.acquire
      .mutate({ remote, path })
      .then((result) => {
        if (!live || generation.current !== request) {
          void trpc.htmlPages.release.mutate({ nonce: result.nonce }).catch(() => undefined)
          return
        }
        nonce = result.nonce
        publicationRef.current = result
        setPublication(result)
      })
      .catch(() => undefined)
    const unregister = registerBuffer(
      async () => {},
      async () => {},
      (value) => {
        lockedRef.current = value
        setLocked(value)
      },
    )
    return () => {
      live = false
      generation.current = request + 1
      unregister()
      publicationRef.current = null
      if (nonce !== null) void trpc.htmlPages.release.mutate({ nonce }).catch(() => undefined)
    }
  }, [remote, path, version, displayed, session, activeRemote, revision])

  useEffect(() => {
    const current = publication
    if (!displayed || current === null || remote === null) return
    let live = true
    const check = () => {
      void trpc.htmlPages.state
        .query({ remote, path, nonce: current.nonce })
        .then((result) => {
          if (live && publicationRef.current?.nonce === current.nonce)
            setFingerprint(result.fingerprint)
        })
        .catch(() => undefined)
    }
    check()
    const timer = window.setInterval(check, 500)
    return () => {
      live = false
      window.clearInterval(timer)
    }
  }, [publication, remote, path, displayed])

  useDisplayedRevision({
    remote,
    path,
    displayed: displayed && !locked && publication !== null && fingerprint !== null,
    version: publication?.nonce,
    representation: 'fingerprint',
    publication: publication?.nonce,
    matches: (captured) =>
      !lockedRef.current &&
      publicationRef.current?.nonce === publication?.nonce &&
      fingerprintRef.current === captured,
  })

  if (!displayed || publication === null) return null
  return (
    <iframe
      key={publication.nonce}
      src={publication.url}
      sandbox="allow-scripts allow-popups"
      aria-label={basename(path)}
      className="block min-h-0 w-full flex-1 border-0"
      onLoad={() => {
        void trpc.htmlPages.state
          .query({ remote: remote!, path, nonce: publication.nonce })
          .then((result) => {
            if (publicationRef.current?.nonce === publication.nonce)
              setFingerprint(result.fingerprint)
          })
          .catch(() => undefined)
      }}
    />
  )
}
