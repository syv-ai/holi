import { atom, useAtomValue } from 'jotai'
import { snapshotAtom, trpc, openExternal } from '@/plugin-api'
import type { PathClaim } from '@/plugin-api/types'
import { isLinkFilePath, linkTitle, parseLinkFile, snapshotLinks } from '../shared/link-file'
import { isWebUrl } from '../shared/preview'
import { PreviewCard } from './preview-card'
import { linksCap } from './links-cap'

const linksAtom = atom(
  (get) => new Map(snapshotLinks(get(snapshotAtom)).items.map((l) => [l.path, l])),
)

function LinkCard({ path, floating }: { path: string; floating: boolean }) {
  const link = useAtomValue(linksAtom).get(path)
  if (link === undefined) return null
  return <PreviewCard url={link.url} title={linkTitle(path)} floating={floating} />
}

export const LINK_PATH_CLAIM: PathClaim = {
  match: isLinkFilePath,
  create: {
    id: 'link',
    label: 'New Link',
    placeholder: 'Paste a web address',
    asksName: true,
    fromUrl: true,
    run: async ({ remote, parent, name }) => {
      const url = name.trim()
      if (!isWebUrl(url)) throw new Error('That isn’t a web address: it starts with https://.')
      return (await linksCap.create(remote, { url, folder: parent })).path
    },
  },
  hover: ({ path }) => <LinkCard path={path} floating />,
  banner: ({ path }) => <LinkCard path={path} floating={false} />,
  rowMenu: [
    {
      label: 'Open in Browser',
      when: (path, snapshot) => snapshotLinks(snapshot).items.some((l) => l.path === path),
      run: ({ remote, path }) =>
        void trpc.notes.read.query({ remote, path }).then((text) => {
          const { url } = parseLinkFile(text, path)
          openExternal(url)
        }),
    },
  ],
}
