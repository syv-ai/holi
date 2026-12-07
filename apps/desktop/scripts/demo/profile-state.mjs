export const DEMO_VIEWER = {
  token: 'holi-demo-not-a-token',
  accountId: 1001,
  login: 'ada-holm',
  name: 'Ada Holm',
  scopes: ['repo', 'read:user', 'read:org'],
}

export function serializeDemoSession(viewer = DEMO_VIEWER) {
  const data = Buffer.from(JSON.stringify(viewer)).toString('base64')
  return JSON.stringify({ v: 1, data })
}

export function serializeDemoVaults(entries) {
  return JSON.stringify(
    [...entries].sort((a, b) => a.remote.localeCompare(b.remote)),
    null,
    2,
  )
}
