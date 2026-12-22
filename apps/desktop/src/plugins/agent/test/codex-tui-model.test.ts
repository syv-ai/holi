import { afterEach, describe, expect, it } from 'vitest'
import { gzipSync } from 'node:zlib'
import { startCodexTuiModel } from './fixtures/codex-tui-model'

const models: ReturnType<typeof startCodexTuiModel>[] = []
afterEach(async () => {
  await Promise.all(models.splice(0).map((model) => model.close()))
})
async function start(mode: 'success' | 'approval' | 'held' = 'success', assistantText?: string) {
  const model = startCodexTuiModel({ mode, assistantText })
  models.push(model)
  await model.ready
  return model
}

async function post(
  port: number,
  body: Buffer | string,
  headers: Record<string, string> = {},
  signal?: AbortSignal,
) {
  return fetch(`http://127.0.0.1:${port}/v1/responses`, {
    method: 'POST',
    headers,
    body: body as BodyInit,
    signal,
  })
}

describe('loopback Codex Responses model', () => {
  it('streams a completed answer and records request input', async () => {
    const model = await start()
    const response = await post(
      model.port,
      JSON.stringify({ input: [{ role: 'user', content: 'hello' }] }),
    )
    const stream = await response.text()
    expect(response.status).toBe(200)
    expect(stream).toContain('native fixture answer')
    expect(stream).toContain('response.completed')
    expect(model.requests[0]?.modelRequest).toEqual({ input: [{ role: 'user', content: 'hello' }] })
  })

  it('streams the selected fixture response consistently through completion', async () => {
    const answer = 'https://example.invalid/fixture\nAllow this tool? Yes No.'
    const model = await start('success', answer)
    const response = await post(
      model.port,
      JSON.stringify({ input: [{ role: 'user', content: 'links' }] }),
    )
    const events = (await response.text())
      .split('\n')
      .filter((line) => line.startsWith('data: '))
      .map((line) => JSON.parse(line.slice(6)))
    expect(events.find((event) => event.type === 'response.output_text.delta')?.delta).toBe(answer)
    expect(
      events.find((event) => event.type === 'response.completed')?.response.output[0].content[0]
        .text,
    ).toBe(answer)
  })

  it('holds an in-flight response until disconnect and then recovers on the same loopback model', async () => {
    const model = await start('held')
    const controller = new AbortController()
    const held = await post(
      model.port,
      JSON.stringify({ input: [{ role: 'user', content: 'interrupt me' }] }),
      {},
      controller.signal,
    )
    expect(held.status).toBe(200)
    const reader = held.body!.getReader()
    const decoder = new TextDecoder()
    let received = ''
    while (!received.includes('Held-open synthetic response.')) {
      const chunk = await reader.read()
      expect(chunk.done).toBe(false)
      received += decoder.decode(chunk.value, { stream: true })
    }
    expect(received).not.toContain('response.completed')
    expect(model.responses[0]?.state).toBe('held')
    const continued = reader.read()
    controller.abort()
    await expect(continued).rejects.toThrow()
    await expect.poll(() => model.responses[0]?.state).toBe('cancelled')
    expect(model.responses[0]?.completionSent).toBe(false)
    const prompt = 'exact recovery prompt'
    const recovered = await post(
      model.port,
      JSON.stringify({ input: [{ role: 'user', content: prompt }] }),
    )
    const stream = await recovered.text()
    expect(stream).toContain('response.completed')
    expect(stream).toContain('native fixture answer')
    expect(model.requests.map(({ modelRequest }) => modelRequest)).toEqual([
      { input: [{ role: 'user', content: 'interrupt me' }] },
      { input: [{ role: 'user', content: prompt }] },
    ])
  })

  it('accepts gzip requests and emits one approval call before subsequent answers', async () => {
    const model = await start('approval')
    const trigger = {
      input: [{ role: 'user', content: 'exercise fixture command' }],
    }
    const first = await post(model.port, gzipSync(Buffer.from(JSON.stringify(trigger))), {
      'content-encoding': 'gzip',
    })
    const firstText = await first.text()
    const next = await post(
      model.port,
      JSON.stringify({ input: [{ type: 'function_call_output', output: 'cancelled' }] }),
    )
    expect(firstText).toContain('"name":"exec_command"')
    expect(firstText).toContain('holi-528-fixture')
    expect(await next.text()).toContain('native fixture answer')
    expect(model.requests).toHaveLength(2)
    expect(JSON.stringify(model.requests)).toContain('exercise fixture command')
    expect(JSON.stringify(model.requests)).toContain('cancelled')
  })

  it('rejects invalid routes, methods, encodings, malformed and oversized bodies', async () => {
    const model = await start()
    expect((await fetch(`http://127.0.0.1:${model.port}/wrong`, { method: 'POST' })).status).toBe(
      404,
    )
    expect((await fetch(`http://127.0.0.1:${model.port}/v1/responses`)).status).toBe(404)
    expect((await post(model.port, '{}', { 'content-encoding': 'br' })).status).toBe(415)
    expect((await post(model.port, '{')).status).toBe(400)
    expect((await post(model.port, 'x'.repeat(1024 * 1024 + 1))).status).not.toBe(200)
  })

  it('closes idempotently and refuses later connections', async () => {
    const model = await start()
    await model.close()
    await model.close()
    await expect(post(model.port, '{}')).rejects.toThrow()
  })
})
