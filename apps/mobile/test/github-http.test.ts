import { describe, expect, it } from 'vitest'
import { createGitHubHttp } from '../app/github-http'

describe('native GitHub HTTP', () => {
  it('adapts statuses, headers and JSON while refusing redirects', async () => {
    const http = createGitHubHttp(async () => ({
      statusCode: 302,
      content: { toJSON: () => ({ access_token: 'secret' }) },
    }))
    const signal = { aborted: false, addEventListener() {}, removeEventListener() {} }
    const response = await http.deviceAuth('https://github.com/login/device/code', {
      method: 'POST',
      headers: {},
      body: 'code=secret',
      signal,
    })
    expect(response.status).toBe(302)
    expect(response.headers.has('location')).toBe(false)
    await expect(response.json()).rejects.toThrow('redirect')
    await expect(
      http.deviceAuth('https://evil.example/login/device/code', {
        method: 'POST',
        headers: {},
        body: '',
        signal,
      }),
    ).rejects.toThrow('Unsupported')
  })
})
