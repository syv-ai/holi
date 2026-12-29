import { sendQuestion, type MainPlugin } from '../../../main/plugin-api'
import { COMMUNICATIONS_INFO } from '../info'
import { communicationsCapabilities, COMMUNICATIONS_NAMESPACES } from './capabilities'
import { providerCliCapabilities } from './provider-cli'

export const communicationsMain: MainPlugin = {
  info: COMMUNICATIONS_INFO,
  activate(ctx) {
    return ctx.register(COMMUNICATIONS_NAMESPACES, {
      ...communicationsCapabilities(ctx),
      ...providerCliCapabilities(ctx, sendQuestion(ctx.call)),
    })
  },
}
