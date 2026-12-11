import type { RendererPlugin } from '@/plugin-api'
import { LINKS_INFO } from '../info'
import { LINK_PATH_CLAIM } from './claim'

export const linksRenderer: RendererPlugin = {
  info: LINKS_INFO,
  claims: [LINK_PATH_CLAIM],
}
