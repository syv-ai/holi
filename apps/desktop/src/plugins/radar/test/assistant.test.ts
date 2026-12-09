/**
 * The Radar assistant's briefs (renderer/assistant.ts): every change carries
 * its scope as one shell word, whatever the project is called, and the
 * question verb names the flag `radar.ask` reads; both teach changing one
 * task's path, with a phrase table and the rules for it.
 */
import { describe, expect, it } from 'vitest'
import { commandPrompt, threadPrompt } from '../renderer/assistant'
import type { Item } from '../shared/rank'

const item: Item = {
  id: 'tasks:reply',
  signalId: 'tasks:reply',
  source: 'tasks',
  kind: 'task',
  title: 'Reply to Simon',
  reason: 'Due today',
  tier: 2,
  pinned: false,
  version: 'v1',
  at: '2026-12-08T08:00:00Z',
}

describe('the briefs', () => {
  it('quote the scope as one shell word, spaces and both quote kinds included', () => {
    const scope = `project:Anna's "big" plan`
    const prompt = threadPrompt({ id: scope, title: 'x', kind: 'project' }, [], 'hi')
    expect(prompt).toContain(`--by chat --scope 'project:Anna'\\''s "big" plan'`)
    expect(prompt).toContain(`holi radar ask 'project:Anna'\\''s "big" plan' "<question>"`)
  })

  it('name the flag the question verb reads', () => {
    const prompt = commandPrompt(item, 'tell him yes', { scope: 'all', kase: null })
    expect(prompt).toContain('--itemId <id>')
    expect(prompt).not.toContain('--item <id>')
    expect(prompt).toContain(`--scope 'all'`)
  })

  it('teach the path verbs, each with an example phrase', () => {
    for (const prompt of [
      threadPrompt({ id: 'project:Holi', title: 'Holi', kind: 'project' }, [item], 'hi'),
      commandPrompt(item, 'skip the preview', { scope: 'project:Holi', kase: null }),
    ]) {
      for (const verb of [
        'holi radar step <id> --to <next|back|build|review|test|pr|merge|deploy>',
        'holi radar step <id> --skip <step>',
        '--unskip <step>',
        "holi radar step <id> --add '<title>'",
        '--before <step>',
        'holi radar step <id> --remove <x:id>',
        'holi radar step <id> --done',
        '--tested',
        'holi radar workflow <id> <code-change|plain>',
      ]) {
        expect(prompt).toContain(verb)
      }
      expect(prompt).toContain(`"it's backend only" → \`holi radar step <id> --skip test\``)
      expect(prompt).toContain(
        '"this needs an estimate first" → `holi radar step <id> --add \'Estimate\'`',
      )
      expect(prompt).toContain(
        '"go back to build, the review missed X" → `holi radar step <id> --to build`; tell its Dash task what was missed only if I asked you to send it',
      )
      expect(prompt).toContain('"this isn\'t code work" → `holi radar workflow <id> plain`')
      expect(prompt).toContain(
        '"it needs more information from <person>" → `holi radar snooze <id> --until-person "<person>"`',
      )
      expect(prompt).toContain("with these, `--by chat --scope 'project:Holi'` on each too")
    }
  })

  it('say a path change is undoable, so it is done without asking, and act only on my plain word', () => {
    for (const prompt of [
      threadPrompt({ id: 'all', title: 'Everything', kind: 'all' }, [], 'hi'),
      commandPrompt(item, 'skip the preview', { scope: 'all', kase: null }),
    ]) {
      expect(prompt).toContain(
        'A change to a path (step, skip, unskip, add, remove, done, workflow) is undoable too: act without asking.',
      )
      expect(prompt).toContain(
        'Never run `holi radar act` (open a pull request, merge) unless my message says so in plain words.',
      )
    }
  })

  it('quote a step’s title as one shell word, in single quotes, and say so', () => {
    const prompt = commandPrompt(item, 'x', { scope: 'all', kase: null })
    expect(prompt).not.toContain('--add "')
    expect(prompt).toContain(
      "the title is one shell word in single quotes, as the scope is (`--add 'Ask Anna'\\''s team'`)",
    )
  })

  it('say that bringing Review on asks an agent, so only when I asked for a review', () => {
    for (const prompt of [
      threadPrompt({ id: 'all', title: 'Everything', kind: 'all' }, [], 'hi'),
      commandPrompt(item, 'x', { scope: 'all', kase: null }),
    ]) {
      expect(prompt).toContain(
        'moving a task onto Review (`--to review`) or bringing Review back (`--unskip review`) asks for a review, and Radar’s review is a message to its Dash task, an agent. Do that only when I asked for a review.',
      )
    }
  })

  it('show each item’s path compactly: in the conversation’s list and the command’s facts', () => {
    const flowing: Item = {
      ...item,
      id: 'tasks:fix',
      title: 'Fix the export',
      flow: {
        workflow: 'code-change',
        step: 'review',
        title: 'Review',
        index: 2,
        total: 6,
        steps: [
          { id: 'build', title: 'Build' },
          { id: 'x:estimate', title: 'Estimate', extra: true },
          { id: 'review', title: 'Review' },
          { id: 'pr', title: 'Pull request' },
          { id: 'merge', title: 'Merge' },
          { id: 'deploy', title: 'Deploy' },
        ],
        skipped: ['test'],
        guessed: true,
        ball: 'you',
        line: 'Start the review when it is ready',
        action: null,
        place: null,
      },
    }
    const thread = threadPrompt(
      { id: 'all', title: 'Everything', kind: 'all' },
      [flowing, item],
      'hi',
    )
    expect(thread).toContain(
      '- `tasks:fix` Fix the export (Due today) · Review 3/6 · own: x:estimate · skipped: test · guessed',
    )
    expect(thread).toContain('- `tasks:reply` Reply to Simon (Due today)\n')
    const command = commandPrompt(flowing, 'x', { scope: 'all', kase: null })
    expect(command).toContain('- its path: Review 3/6 · own: x:estimate · skipped: test · guessed')
    expect(commandPrompt(item, 'x', { scope: 'all', kase: null })).not.toContain('- its path:')
  })

  it('keep a path change to the one task: the item in a command, a question when a conversation is unclear', () => {
    const command = commandPrompt(item, 'skip the preview', { scope: 'all', kase: null })
    expect(command).toContain(
      'Change the path of only the task I named: this item, `tasks:reply`, and no other.',
    )
    const thread = threadPrompt({ id: 'all', title: 'Everything', kind: 'all' }, [item], 'hi')
    expect(thread).toContain(
      'Change the path of only the task I named: when it is not clear which task I mean, ask with `holi radar ask`',
    )
  })
})
