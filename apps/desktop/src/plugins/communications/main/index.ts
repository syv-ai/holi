import type { MainPlugin } from '../../../main/plugin-api'
import { COMMUNICATIONS_INFO } from '../info'
import { communicationsCapabilities, COMMUNICATIONS_NAMESPACES } from './capabilities'

export const communicationsMain: MainPlugin = {
  info: COMMUNICATIONS_INFO,
  activate(ctx) {
    return ctx.register(COMMUNICATIONS_NAMESPACES, communicationsCapabilities(ctx))
  },
}
