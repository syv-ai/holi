export interface Repo {
  remote: string
  private: boolean
  visibility: 'public' | 'private' | 'internal'
  pushedAt: string
  defaultBranch: string
  sizeKb: number
  canPush: boolean
  canAdmin: boolean
  owner: { login: string; kind: 'user' | 'org' }
  isVault: boolean
}
