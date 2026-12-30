import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { protonMail } from '../main/cli'
import { mailWrites } from '../main/mail-write'

const scope = { vault: 'test/vault', provider: 'proton', account: 'ada' }
const thread = 'T'.repeat(86) + '=='
const draft = {
  to: [{ address: 'kai@example.test' }],
  cc: [],
  bcc: [],
  subject: 'Idées 北',
  bodyText: 'Hej, Zażółć!',
  attachments: [],
}
const fixture =
  "const fs = require('node:fs')\nconst [state, receipts] = process.argv.slice(2, 4)\nconst args = process.argv.slice(4)\nconst id = 'D'.repeat(86) + '=='\nconst answer = (action, dry_run = false) => ({action,count:1,dry_run,ids:[id]})\nconst json = (value) => console.log(JSON.stringify(value))\nconst flag = (name) => args.find((item) => item.startsWith('--' + name + '='))?.split('=').slice(1).join('=')\nif (args[0] === '--version') { console.log('proton version 5.11.0'); return }\nif (args[args.indexOf('--profile') + 1] !== 'holi-test') process.exit(2)\nif (args.includes('account')) { json({profile:'holi-test',session:'valid',unlocked:true,id:'ada',email:'ada@example.test'}); return }\nconst command = args.slice(args.indexOf('mail') + 1, args.indexOf('mail') + 3).join(' ')\nif (command === 'messages get' && args.includes('--dry-run') && args.includes('--render=raw')) { json(JSON.parse(fs.readFileSync(state))); return }\nif (command === 'drafts update' && args.includes('--dry-run')) { json(answer('updated',true)); return }\nif (command === 'conversations get' && args.includes('--dry-run')) { json({messages:[{id,subject:'Idées 北',from:{Address:'default@example.test'}}]}); return }\nif ((command === 'messages reply' || command === 'messages send') && args.includes('--dry-run')) { json({action:'sent',count:1,dry_run:true}); return }\nif (!args.includes('--yes')) process.exit(2)\nif (command === 'conversations move' && flag('into') === 'archive') { fs.appendFileSync(receipts,'archived\\n'); json({...answer('moved'),ids:[args.at(-1)]}); return }\nif (command === 'drafts create' || command === 'drafts update') {\n  if (flag('body') !== '-') process.exit(2)\n  fs.writeFileSync(state,JSON.stringify({id,from:{Address:'ada@example.test'},to:[{Address:flag('to')}],cc:null,bcc:null,subject:flag('subject'),body:fs.readFileSync(0,'utf8'),attachments:[],mime_type:'text/plain'}))\n  json(answer(command === 'drafts create' ? 'created' : 'updated')); return\n}\nif (command === 'conversations star') { json({action:'starred',count:0,dry_run:false}); return }\nif (command === 'messages reply' && flag('to') === 'kai@example.test' && flag('cc') === 'other@example.test' && args.includes('--no-quote') && args.at(-1) === id && fs.readFileSync(0,'utf8') === 'Hej, Zażółć!') { fs.appendFileSync(receipts,'replied'+String.fromCharCode(10)); json(answer('sent')); return }\nif (command === 'messages send' && flag('to') === 'kai@example.test' && flag('body') === '-') { fs.appendFileSync(receipts,'submitted\\n'); process.exit(1) }\nprocess.exit(2)"

test('archives mail and edits a Proton draft without replaying a send whose receipt was lost', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'holi-proton-mail-test-'))
  try {
    const state = join(dir, 'state')
    const receipts = join(dir, 'receipts')
    const script = join(dir, 'fixture.cjs')
    await writeFile(script, fixture)
    await writeFile(
      join(dir, 'proton-cli'),
      '#!/bin/sh\nexec "' +
        process.execPath +
        '" "' +
        script +
        '" "' +
        state +
        '" "' +
        receipts +
        '" "$@"\n',
      { mode: 0o700 },
    )
    vi.stubEnv('PATH', dir + delimiter + process.env.PATH)
    const admissions: unknown[] = []
    const ops = mailWrites(
      scope,
      (args, signal, options) =>
        protonMail({ profile: 'holi-test', id: 'ada' }, args, signal, options),
      async (request) => {
        admissions.push(request)
      },
    )
    const signal = new AbortController().signal
    expect(await ops.triage({ threadId: thread, action: 'archive' }, signal)).toMatchObject({
      ok: true,
    })
    expect(await ops.triage({ threadId: thread, action: 'star' }, signal)).toMatchObject({
      ok: false,
    })
    expect(
      await ops.send(
        {
          draft: {
            ...draft,
            threadId: thread,
            subject: 'Re: Idées 北',
            cc: [{ address: 'other@example.test' }],
          },
        },
        signal,
      ),
    ).toMatchObject({ ok: true })
    expect(admissions).toEqual([
      {
        kind: 'reply',
        recipients: ['kai@example.test', 'other@example.test'],
        target: 'D'.repeat(86) + '==',
        subject: 'Re: Idées 北',
        body: 'Hej, Zażółć!',
      },
    ])
    const created = await ops.createDraft({ draft }, signal)
    if (!created.ok) throw new Error(created.error.message)
    const draftId = created.value.id
    const before = await ops.reviewDraft({ draftId }, signal)
    if (!before.ok) throw new Error(before.error.message)
    const revised = { ...draft, bodyText: 'Ændret tekst — 修正' }
    expect(await ops.updateDraft({ draftId, draft: revised }, signal)).toMatchObject({
      ok: true,
      value: { id: draftId },
    })
    expect(
      await ops.send({ draftId, expectedFingerprint: before.value.fingerprint }, signal),
    ).toMatchObject({ ok: false, error: { code: 'conflict' } })
    const review = await ops.reviewDraft({ draftId }, signal)
    expect(review).toMatchObject({
      ok: true,
      value: { body: 'Ændret tekst — 修正', subject: 'Idées 北' },
    })
    if (!review.ok) throw new Error(review.error.message)
    expect(
      await ops.send({ draftId, expectedFingerprint: review.value.fingerprint }, signal),
    ).toMatchObject({ ok: false, error: { code: 'unsupported' } })
    expect(await ops.send({ draft: revised }, signal)).toMatchObject({
      ok: false,
      error: { code: 'uncertain' },
    })
    expect(await readFile(receipts, 'utf8')).toBe('archived\nreplied\nsubmitted\n')
  } finally {
    vi.unstubAllEnvs()
    await rm(dir, { recursive: true, force: true })
  }
})
