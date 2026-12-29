import { describe, expect, it } from 'vitest'
import { parseDreamPreview, previewDream } from '../main/dream-memory'

describe('dream memory', () => {
  it('archives only selected dated facts and appends validated additions', () => {
    const memory = '- keep this personal note\n- 2026-01-02 · old choice\n'
    const preview = previewDream(
      memory,
      JSON.stringify({ archive: [1], add: ['use dark mode'] }),
      '2026-01-03',
    )

    expect(preview).toEqual({
      before: memory,
      after: '- keep this personal note\n- 2026-01-03 · use dark mode\n',
      archived: ['- 2026-01-02 · old choice'],
      reply: '{"archive":[1],"add":["use dark mode"]}',
      date: '2026-01-03',
    })
  })

  it('rejects invalid archive indices and forged previews', () => {
    const memory = '- 2026-01-02 · old choice\n'

    expect(previewDream(memory, '{"archive":[1],"add":[]}', '2026-01-03')).toBeNull()
    expect(
      parseDreamPreview({
        before: memory,
        after: 'forged',
        archived: [],
        reply: '{"archive":[],"add":[]}',
        date: '2026-01-03',
      }),
    ).toBeUndefined()
  })
})
