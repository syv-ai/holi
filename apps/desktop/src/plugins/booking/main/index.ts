/**
 * Room booking's main side (docs/features/booking.md): the sign-in to the
 * booking site, kept per machine, and the `booking.*` capabilities behind the
 * Booking app, the settings section and the agent's `holi booking`. It seeds
 * `Booking.local.app`, which runs on the vault apps plugin.
 */
import type { MainPlugin } from '../../../main/plugin-api'
import { BOOKING_INFO } from '../info'
import { createBookingApi } from './api'
import { createBookingAuth } from './auth'
import { BOOKING_NAMESPACES, bookingCapabilities } from './capabilities'
import type { MailLookup } from './login-mail'
import { bookingSeed } from './seed'
import { BIRDS_AT_FIVE } from './site'

export const bookingMain: MainPlugin = {
  info: BOOKING_INFO,
  seed: bookingSeed,
  async activate(ctx) {
    // The keychain is Electron's, loaded only when the plugin starts.
    const { createKeychainSessionStore } = await import('./electron')
    const api = createBookingApi(BIRDS_AT_FIVE)
    // The session file is the machine's, so every vault reads the same one.
    const auth = createBookingAuth({ api, store: createKeychainSessionStore(ctx.userData) })

    /** Gmail, read through the Google plugin's own capabilities in this vault. */
    const mailFor = (remote: string): MailLookup => {
      if (remote !== ctx.remote) throw new Error('Gmail is read in the open vault only')
      return {
        async search(query) {
          const page = (await ctx.call('google.search', { query })) as {
            threads: { id: string; date: string }[]
          }
          return page.threads
        },
        async messages(id) {
          const thread = (await ctx.call('google.thread', { id })) as {
            messages: { date: string; body: string; html: string | null }[]
          }
          return thread.messages
        },
      }
    }

    return ctx.register(
      BOOKING_NAMESPACES,
      bookingCapabilities({ site: BIRDS_AT_FIVE, api, auth, mailFor }),
    )
  },
}
