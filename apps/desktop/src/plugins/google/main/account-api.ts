import { GoogleApi } from './api'
import type { GoogleSession } from './session'

export function accountApi(sub: string, sessionForSub: (sub: string) => GoogleSession | null) {
  return (untilDispatched?: AbortSignal) => {
    const session = sessionForSub(sub)
    if (session === null) throw new Error('that Google account is no longer connected')
    return new GoogleApi({
      accessToken: () => session.getAccessToken(),
      assertRequest: () => {
        if (sessionForSub(sub) !== session)
          throw new Error('that Google account is no longer connected')
      },
      untilDispatched,
    })
  }
}
