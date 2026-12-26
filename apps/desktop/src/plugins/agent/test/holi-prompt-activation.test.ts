import { chmod, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { PluginCtx } from '../../../main/plugin-api'
import { PRESETS } from '../main/harness/record'
import { A, adapters, rig } from './activation-fixture'

const RECORDER = (dir: string) => `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const file = path.join(${JSON.stringify(dir)}, process.pid + '.json');
const seen = { argv: process.argv.slice(2), lines: [] };
const save = () => fs.writeFileSync(file, JSON.stringify(seen));
save();
const emit = (record) => process.stdout.write(JSON.stringify(record) + '\\n');
if (seen.argv[0] === 'exec' && seen.argv.join(' ').includes('Keep working.')) {
  emit({ type: 'turn.started' });
  setInterval(() => {}, 1000);
} else if (seen.argv[0] === 'exec') {
  emit({ type: 'turn.started' });
  emit({ type: 'item.completed', item: { type: 'agent_message', text: 'Draft in tilbud/note.md.' } });
  emit({ type: 'turn.completed' });
  process.exit(0);
}
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  seen.lines.push(line);
  save();
  const command = JSON.parse(line);
  if (command.type === 'prompt') {
    emit({ type: 'agent_start' });
    if (line.includes('Keep working.')) return;
    emit({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop' } });
    emit({ type: 'agent_settled' });
  } else if (command.type === 'get_session_stats') {
    emit({ type: 'response', id: command.id, success: true, data: {} });
  }
});
`

const LIMIT = 90_000
vi.setConfig({ testTimeout: LIMIT })
const until = (check: () => Promise<void>) => vi.waitFor(check, { timeout: LIMIT })

async function recordAgents({
  enter,
  call,
  userData,
}: Pick<Awaited<ReturnType<typeof rig>>, 'enter' | 'call' | 'userData'>): Promise<string> {
  const seen = join(userData, 'spawned')
  const executable = join(userData, 'agent-recorder')
  const person = join(userData, 'synthetic-codex-home')
  await mkdir(seen)
  await mkdir(person)
  await writeFile(join(person, 'auth.json'), '{"fixture":"not a credential"}')
  await writeFile(executable, RECORDER(seen))
  await chmod(executable, 0o755)
  await enter(A)
  for (const id of ['pi', 'codex'] as const) {
    await call(A, 'agent.harnessSave', {
      harness: {
        ...PRESETS.find((preset) => preset.id === id)!,
        command: { bin: executable, args: [] },
        ...(id === 'codex' ? { env: { CODEX_HOME: person } } : {}),
      },
    })
  }
  return seen
}

it("tells a Holi's run about Holi commands on the agents whose runs reach them", async () => {
  const { enter, call, roots, userData } = await rig(undefined, undefined, true, {
    retainedContexts: true,
  })
  const seen = await recordAgents({ enter, call, userData })
  adapters.run.mockImplementation(async (_bin, args) =>
    args.includes('--bg') ? 'backgrounded · abc12345 · Scout' : '[]',
  )
  await mkdir(join(roots[A], 'tilbud'))
  await writeFile(join(roots[A], 'note.md'), 'A note.\n')
  const holi = (await call(A, 'holis.create', {
    name: 'Scout',
    allow: ['Edit(tilbud/**)'],
  })) as { id: string }

  const spawned = async (): Promise<string[]> =>
    Promise.all(
      (await readdir(seen)).map(async (name) => {
        const record = JSON.parse(await readFile(join(seen, name), 'utf8')) as {
          argv: string[]
          lines: string[]
        }
        return [...record.argv, ...record.lines].join('\n')
      }),
    )
  const prompts: Record<string, string> = {}
  const shown: Record<string, unknown> = {}
  for (const provider of ['claude', 'pi', 'codex'] as const) {
    await writeFile(join(roots[A], '.holi/settings/app.local.yaml'), `agentProvider: ${provider}\n`)
    const [listed] = (await call(A, 'holis.list')) as {
      provider: string
      fingerprint: string
      agentRun?: { holiCommands: boolean }
    }[]
    expect(listed!.provider).toBe(provider)
    shown[provider] = listed!.agentRun?.holiCommands
    await call(A, 'holis.approve', { holi: holi.id, fingerprint: listed!.fingerprint })
    const before = new Set(await spawned())
    await call(A, 'holis.send', { holi: holi.id, path: 'note.md' })
    if (provider === 'claude') {
      prompts[provider] = adapters.run.mock.calls
        .filter(([, args]) => args.includes('--bg'))
        .map(([, args]) => args.join('\n'))
        .at(-1)!
      continue
    }
    await until(async () => {
      const fresh = (await spawned()).filter(
        (text) => !before.has(text) && text.includes('note.md'),
      )
      expect(fresh).toHaveLength(1)
      prompts[provider] = fresh[0]!
    })
  }

  await until(async () => {
    const [listed] = (await call(A, 'holis.list')) as { runs: Record<string, unknown>[] }[]
    expect(listed!.runs).toEqual([
      expect.objectContaining({
        report: expect.objectContaining({ text: 'Draft in tilbud/note.md.', needsYou: false }),
      }),
      expect.not.objectContaining({ report: expect.anything() }),
      expect.not.objectContaining({ report: expect.anything() }),
    ])
  })

  const onCodex = (await call(A, 'holis.context', { holi: holi.id })) as {
    approval: string
    provider: string
  }
  expect(onCodex.provider).toBe('codex')
  await writeFile(join(roots[A], '.holi/settings/app.local.yaml'), 'agentProvider: claude\n')
  expect(
    await call(A, 'holis.run', {
      holi: holi.id,
      approval: onCodex.approval,
      provider: 'codex',
      name: 'Digest',
      prompt: 'Read the digest notes.',
      allow: [],
    }),
  ).toMatchObject({ ok: true })
  await until(async () => {
    const named = (await spawned()).filter((text) => text.includes('Read the digest notes.'))
    expect(named).toHaveLength(1)
    prompts['named'] = named[0]!
  })
  expect(prompts['named']).toContain('<soul>')
  expect(prompts['named']).not.toContain('<memory_rules>')

  for (const provider of ['claude', 'pi', 'codex'] as const) {
    expect(prompts[provider]).toContain(`You are the Holi \`${holi.id}\``)
    expect(prompts[provider]).toContain('<soul>')
  }
  expect({
    claude: prompts['claude']!.includes('<memory_rules>'),
    pi: prompts['pi']!.includes('<memory_rules>'),
    codex: prompts['codex']!.includes('<memory_rules>'),
  }).toEqual({ claude: true, pi: true, codex: false })
  expect(prompts['codex']).not.toContain('holi holis')
  expect(shown).toEqual({ claude: true, pi: true, codex: false })
})

it('hears a job in the session list before the call that started it answers', async () => {
  let plugin!: PluginCtx
  let listed: string[] = []
  const { enter, call, userData } = await rig(undefined, undefined, true, {
    retainedContexts: true,
    plugins: [
      {
        info: {
          id: 'probe',
          label: 'Probe',
          default: true,
          builtIn: true,
          requires: ['agent'],
        },
        activate: async (ctx) => {
          plugin = ctx
          return ctx.hear('agent', 'sessions', (list) => {
            listed = (list as { id: string }[]).map(({ id }) => id)
          })
        },
      },
    ],
  })
  await recordAgents({ enter, call, userData })
  const { sessionId } = (await plugin.call('agent.job', {
    provider: 'codex',
    name: 'Scout',
    prompt: 'Read the note.',
    allow: [],
  })) as { sessionId: string }
  expect(listed).toContain(sessionId)
})

it.each(['codex', 'pi'] as const)(
  "keeps a %s run as stopped in its automation's history when its Holi is removed",
  async (provider) => {
    const { enter, call, roots, userData } = await rig(undefined, undefined, true, {
      retainedContexts: true,
    })
    await recordAgents({ enter, call, userData })
    adapters.run.mockRejectedValue(new Error('no Claude Code here'))
    await writeFile(join(roots[A], '.holi/settings/app.local.yaml'), `agentProvider: ${provider}\n`)
    const holi = (await call(A, 'holis.create', { name: 'Scout' })) as { id: string }
    const saved = (await call(A, 'schedules.save', {
      draft: {
        name: 'Digest',
        crons: ['0 * * * *'],
        prompt: 'Keep working.',
        allow: [],
        holi: holi.id,
      },
    })) as { path: string; fingerprint: string }
    await call(A, 'schedules.enable', { schedule: saved.path, fingerprint: saved.fingerprint })
    await call(A, 'schedules.run', { schedule: saved.path })
    expect(await call(A, 'agent.sessions')).toMatchObject([{ provider, state: 'working' }])
    await call(A, 'holis.remove', { holi: holi.id })
    expect(await call(A, 'schedules.list')).toMatchObject({
      schedules: [{ runs: [{ outcome: 'started', stopped: true }] }],
    })
    expect(await call(A, 'agent.stopRuns', { ids: ['j0123456789ab'] })).toMatchObject({
      gone: ['j0123456789ab'],
    })
  },
)

it.each(['codex', 'pi'] as const)(
  'removes a Holi whose %s run is from before the vault was opened, with no answer from Claude Code',
  async (provider) => {
    const { enter, call, roots, userData, stopRemote } = await rig(undefined, undefined, true, {
      retainedContexts: true,
    })
    await recordAgents({ enter, call, userData })
    adapters.run.mockRejectedValue(new Error('no Claude Code here'))
    await writeFile(join(roots[A], '.holi/settings/app.local.yaml'), `agentProvider: ${provider}\n`)
    await writeFile(join(roots[A], 'note.md'), 'A note.\n')
    const holi = (await call(A, 'holis.create', { name: 'Scout' })) as {
      id: string
      fingerprint: string
    }
    await call(A, 'holis.approve', { holi: holi.id, fingerprint: holi.fingerprint })
    await call(A, 'holis.send', { holi: holi.id, path: 'note.md' })
    await stopRemote(A)
    await enter(A)
    expect(await call(A, 'holis.list')).toMatchObject([{ jobs: [expect.any(String)] }])
    await call(A, 'holis.remove', { holi: holi.id })
    expect(await call(A, 'holis.list')).toEqual([])
  },
)
