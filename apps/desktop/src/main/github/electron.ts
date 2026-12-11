import { app, safeStorage } from 'electron'
import { join } from 'node:path'
import { GitHubSession } from './session'
import { TokenStore } from './token-store'

export function createSession(userDataDir = app.getPath('userData')): Promise<GitHubSession> {
  return GitHubSession.load({
    store: new TokenStore(join(userDataDir, 'github-auth.enc'), safeStorage),
  })
}
