import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { readCompletedHistory } from './production-native-history.mjs'

for (const provider of ['codex', 'pi']) {
  test(`${provider} completed history is bound to its session and markers`, async () => {
    const root = await mkdtemp(join(tmpdir(), 'holi-native-history-'))
    const config = join(root, 'config')
    const cwd = join(root, 'vault')
    const directory = join(config, 'sessions', '2026', '01')
    const conversationId = '046ccca7-e0ce-4a2a-a2c2-1442822fac47'
    const markers = ['synthetic prompt marker', 'synthetic reply marker']
    await mkdir(directory, { recursive: true })
    await mkdir(cwd)
    const canonicalCwd = await realpath(cwd)
    const rows =
      provider === 'codex'
        ? [
            { type: 'session_meta', payload: { id: conversationId, cwd: canonicalCwd } },
            {
              type: 'response_item',
              payload: {
                type: 'message',
                role: 'user',
                content: [{ type: 'input_text', text: markers[0] }],
              },
            },
            {
              type: 'response_item',
              payload: {
                type: 'message',
                role: 'assistant',
                content: [{ type: 'output_text', text: markers[1] }],
              },
            },
            { type: 'event_msg', payload: { type: 'task_complete' } },
          ]
        : [
            { type: 'session', id: conversationId, cwd: canonicalCwd },
            {
              type: 'message',
              id: 'user-1',
              parentId: null,
              message: { role: 'user', content: [{ type: 'text', text: markers[0] }] },
            },
            {
              type: 'message',
              id: 'assistant-1',
              parentId: 'user-1',
              message: {
                role: 'assistant',
                stopReason: 'stop',
                content: [{ type: 'text', text: markers[1] }],
              },
            },
          ]
    const path = join(directory, 'owned.jsonl')
    try {
      await writeFile(path, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`)
      const history = await readCompletedHistory({ provider, config, cwd, conversationId, markers })
      assert.ok(history, JSON.stringify(rows))
      assert.equal(history.path, await realpath(path))
      assert.equal(history.conversationId, conversationId)
      assert.match(history.sha256, /^[a-f0-9]{64}$/)
      assert.equal(history.content, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`)
      assert.equal(
        await readCompletedHistory({
          provider,
          config,
          cwd,
          conversationId,
          markers: ['absent', markers[1]],
        }),
        null,
      )
      const resumedMarkers = [...markers, 'synthetic followup marker', 'synthetic resumed reply']
      rows.push(
        ...(provider === 'codex'
          ? [
              {
                type: 'response_item',
                payload: {
                  type: 'message',
                  role: 'user',
                  content: [{ type: 'input_text', text: resumedMarkers[2] }],
                },
              },
              {
                type: 'response_item',
                payload: {
                  type: 'message',
                  role: 'assistant',
                  content: [{ type: 'output_text', text: resumedMarkers[3] }],
                },
              },
            ]
          : [
              { type: 'model_change', id: 'model-2', parentId: 'assistant-1' },
              {
                type: 'message',
                id: 'user-2',
                parentId: 'model-2',
                message: { role: 'user', content: [{ type: 'text', text: resumedMarkers[2] }] },
              },
              {
                type: 'message',
                id: 'assistant-2',
                parentId: 'user-2',
                message: {
                  role: 'assistant',
                  stopReason: 'stop',
                  content: [{ type: 'text', text: resumedMarkers[3] }],
                },
              },
            ]),
      )
      if (provider === 'codex') {
        await writeFile(path, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`)
        assert.equal(
          await readCompletedHistory({
            provider,
            config,
            cwd,
            conversationId,
            markers: resumedMarkers,
          }),
          null,
        )
        rows.push({ type: 'event_msg', payload: { type: 'task_complete' } })
      }
      await writeFile(path, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`)
      assert.equal(
        (
          await readCompletedHistory({
            provider,
            config,
            cwd,
            conversationId,
            markers: resumedMarkers,
          })
        ).path,
        await realpath(path),
      )
      assert.equal(
        await readCompletedHistory({
          provider,
          config,
          cwd,
          conversationId,
          markers: [markers[0], 'missing original reply', ...resumedMarkers.slice(2)],
        }),
        null,
      )
      await writeFile(path, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n{`)
      assert.equal(
        await readCompletedHistory({
          provider,
          config,
          cwd,
          conversationId,
          markers: resumedMarkers,
        }),
        null,
      )
      await writeFile(path, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`)
      const linked = join(directory, 'linked.jsonl')
      await symlink(path, linked)
      await assert.rejects(
        readCompletedHistory({ provider, config, cwd, conversationId, markers }),
        /symlink/,
      )
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
}
