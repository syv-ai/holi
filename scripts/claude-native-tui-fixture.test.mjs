import assert from 'node:assert/strict'
import test from 'node:test'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { runClaudeNativeDeliveryAcceptance } from './claude-native-delivery-acceptance.mjs'
import {
  consentToSyntheticWorkspace,
  isolatedEnvironment,
  runClaudeNativeTuiFixture,
} from './claude-native-tui-fixture.mjs'

test('Claude native fixture rejects unsupported versions and timeouts before launch', async () => {
  await assert.rejects(runClaudeNativeTuiFixture({ version: 'latest' }), /2.1.319/)
  await assert.rejects(
    runClaudeNativeTuiFixture({
      install: '/missing',
      version: '2.1.319',
      artifactDirectory: '/tmp/out',
      timeout: 15001,
    }),
    /timeout/,
  )
})

test('failed package setup retains an incomplete receipt without launching a producer', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'holi-claude-setup-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const artifactDirectory = join(root, 'artifacts')
  const result = await runClaudeNativeTuiFixture({
    install: join(root, 'missing'),
    version: '2.1.319',
    artifactDirectory,
  })
  assert.equal(result.outcome, 'unverified')
  assert.equal(result.nativeLaunched, false)
  assert.equal(result.cleanup.runtimeRemoved, true)
  assert.equal(result.cleanup.serverClosed, true)
  assert.deepEqual(result.ownership.targets, [])
  const persisted = JSON.parse(await readFile(join(artifactDirectory, 'receipt.json'), 'utf8'))
  assert.equal(persisted.nativeLaunched, false)
  assert.equal(persisted.outcome, 'unverified')
})

for (const scenario of ['incomplete selector', 'request before selector', 'deadline']) {
  test(
    `constructed producer cannot authorize input after ${scenario}`,
    { skip: process.platform !== 'darwin', timeout: 25000 },
    async (t) => {
      const root = await mkdtemp(join(tmpdir(), 'holi-claude-controller-'))
      t.after(() => rm(root, { recursive: true, force: true }))
      const install = join(root, 'install')
      const packages = join(install, 'node_modules', '@anthropic-ai')
      const wrapper = join(packages, 'claude-code')
      const native = join(packages, `claude-code-darwin-${process.arch}`)
      await mkdir(wrapper, { recursive: true })
      await mkdir(native)
      await writeFile(
        join(wrapper, 'package.json'),
        JSON.stringify({
          name: '@anthropic-ai/claude-code',
          version: '2.1.319',
          bin: { claude: 'bin/claude.exe' },
        }),
      )
      await writeFile(
        join(native, 'package.json'),
        JSON.stringify({
          name: `@anthropic-ai/claude-code-darwin-${process.arch}`,
          version: '2.1.319',
          os: ['darwin'],
          cpu: [process.arch],
        }),
      )
      const body =
        scenario === 'deadline'
          ? 'while :; do sleep 1; done'
          : scenario === 'request before selector'
            ? '/usr/bin/curl -s "$ANTHROPIC_BASE_URL/probe" >/dev/null\nprintf "Quicksafetycheck:Isthisaprojectyoucreatedoroneyoutrust? ❯No,exit Yes,Itrustthisfolder\\n"\nsleep 5'
            : 'printf "No, exit\\n"'
      const binary = join(native, 'claude')
      await writeFile(
        binary,
        '#!/bin/sh\nif [ "$1" = "--version" ]; then printf "2.1.319 (Claude Code)\\n"; exit 0; fi\nif [ "$1" = "--help" ]; then printf "Constructed producer\\n"; exit 0; fi\n' +
          body +
          '\n',
      )
      await chmod(binary, 0o700)
      const result = await runClaudeNativeTuiFixture({
        install: relative(process.cwd(), install),
        version: '2.1.319',
        artifactDirectory: join(root, 'artifacts'),
        timeout: scenario === 'deadline' ? 7500 : 15000,
      })
      const why = JSON.stringify({ detail: result.detail, cleanup: result.cleanup })
      assert.equal(result.outcome, 'unverified', why)
      assert.equal(result.nativeLaunched, true, why)
      assert.deepEqual(result.inputs, [], why)
      assert.equal(result.cleanup.runtimeRemoved, true, why)
      assert.equal(result.cleanup.serverClosed, true, why)
      assert.ok(result.cleanup.processes.length > 0, why)
      assert.ok(
        result.cleanup.processes.every((p) => p.drained),
        why,
      )
      if (scenario === 'request before selector') assert.ok(result.nativeRequests > 0, why)
    },
  )
}

for (const scenario of [
  'fresh yes then API prompt',
  'yes repainted no',
  'API prompt after arrow',
  'stale selection during negotiation',
  'affirmative display then exit before confirmation',
]) {
  test(
    `constructed terminal producer handles ${scenario}`,
    { skip: process.platform !== 'darwin', timeout: 25000 },
    async (t) => {
      const root = await mkdtemp(join(tmpdir(), 'holi-claude-native-frame-'))
      t.after(() => rm(root, { recursive: true, force: true }))
      const install = join(root, 'install')
      const packages = join(install, 'node_modules', '@anthropic-ai')
      const wrapper = join(packages, 'claude-code')
      const native = join(packages, `claude-code-darwin-${process.arch}`)
      await mkdir(wrapper, { recursive: true })
      await mkdir(native)
      await writeFile(
        join(wrapper, 'package.json'),
        JSON.stringify({
          name: '@anthropic-ai/claude-code',
          version: '2.1.319',
          bin: { claude: 'bin/claude.exe' },
        }),
      )
      await writeFile(
        join(native, 'package.json'),
        JSON.stringify({
          name: `@anthropic-ai/claude-code-darwin-${process.arch}`,
          version: '2.1.319',
          os: ['darwin'],
          cpu: [process.arch],
        }),
      )
      const producer = [
        "const clear='\\x1b[2J\\x1b[H';",
        "const yes=clear+'Quicksafetycheck: Is this a project you created or one you trust?\\n  No, exit\\n❯ Yes, I trust this folder\\n';",
        "const no=clear+'Quicksafetycheck: Is this a project you created or one you trust?\\n❯ No, exit\\n  Yes, I trust this folder\\n';",
        "process.stdout.write(no+'\\x1b[?u\\x1b[c\\x1b[>0q');",
        "let input='',negotiated=false,navigated=false;",
        "process.stdin.on('data',b=>{input+=b.toString();",
        "if(!negotiated&&input.includes('holi-fixture(1)')){negotiated=true;",
        scenario === 'stale selection during negotiation' ? 'process.stdout.write(yes+no);' : '',
        "process.stdout.write('\\x1b[>4;2m');}",
        "if(!navigated&&input.includes('\\x1b[B')){navigated=true;",
        scenario === 'stale selection during negotiation'
          ? 'process.exit(0);'
          : scenario === 'yes repainted no'
            ? 'process.stdout.write(yes+no);process.exit(0);'
            : scenario === 'API prompt after arrow'
              ? "process.stdout.write(clear+'Do you want to use this API key?\\n');"
              : 'process.stdout.write(yes);',
        '}',
        scenario === 'affirmative display then exit before confirmation'
          ? "if(input.includes('\\r')){process.stdout.write(yes);process.exit(0);}"
          : "if(input.includes('\\r'))process.stdout.write(clear+'Do you want to use this API key?\\n');",
        '});',
      ].join('')
      const binary = join(native, 'claude')
      await writeFile(
        binary,
        `#!/bin/sh\nif [ "$1" = "--version" ]; then printf "2.1.319 (Claude Code)\\n"; exit 0; fi\nif [ "$1" = "--help" ]; then printf "Constructed producer\\n"; exit 0; fi\nexec ${JSON.stringify(process.execPath)} -e ${JSON.stringify(producer)}\n`,
      )
      await chmod(binary, 0o700)
      const result = await runClaudeNativeTuiFixture({
        install: relative(process.cwd(), install),
        version: '2.1.319',
        artifactDirectory: join(root, 'artifacts'),
        timeout: 15000,
      })
      assert.equal(result.outcome, 'unverified')
      assert.equal(result.nativeLaunched, true)
      assert.equal(result.cleanup.runtimeRemoved, true)
      assert.equal(result.cleanup.serverClosed, true)
      const confirmation = result.inputs.some(
        ({ action }) => action === 'confirm-native-workspace-consent',
      )
      assert.equal(
        confirmation,
        ['fresh yes then API prompt', 'affirmative display then exit before confirmation'].includes(
          scenario,
        ),
        JSON.stringify(result),
      )
      assert.ok(
        result.inputs.some(({ action }) => action === 'terminal-readiness'),
        JSON.stringify(result),
      )
      if (scenario === 'affirmative display then exit before confirmation')
        assert.equal(result.workspaceConsent, undefined, JSON.stringify(result))
      if (scenario === 'API prompt after arrow')
        assert.deepEqual(result.decisionNeeded, { kind: 'native-api-key-consent', approved: false })
    },
  )
}

for (const scenario of [
  'delayed native selection',
  'stop before API consent',
  'retained prompt after navigation',
  'retained prompt during confirmation delay',
  'clear only acknowledgement',
  'stale acknowledgement',
  'clear then exit',
  'different key',
  'repainted selection',
  'replaced prompt',
  'request before confirmation',
  'exited selector',
]) {
  test('synthetic API consent handles ' + scenario, async () => {
    const clear = '\x1b[2J\x1b[H'
    const workspace = (selected) =>
      clear +
      'Quick safety check: Is this a project you created or one you trust?\r\n' +
      (selected
        ? '  No, exit\r\n❯ Yes, I trust this folder\r\n'
        : '❯ No, exit\r\n  Yes, I trust this folder\r\n')
    const key = 'synthetic-local-fixture-not-a-credential'
    const api = (selected, different = false) =>
      clear +
      'Detected a custom API key in your environment\r\nANTHROPIC_API_KEY: sk-ant-...' +
      (different ? 'a-different-key-value' : key.slice(-20)) +
      '\r\nDo you want to use this API key?\r\n' +
      (selected ? '❯ Yes\r\n  No (recommended)\r\n' : '  Yes\r\n❯ No (recommended)\r\n') +
      'Enter to confirm · Esc to cancel\r\n'
    const tui = { output: Buffer.from(workspace(false) + '\x1b[?u\x1b[c\x1b[>0q') }
    let requests = 0
    const inputs = []
    let selection, repaint
    const confirmed = [
      'delayed native selection',
      'clear only acknowledgement',
      'stale acknowledgement',
      'clear then exit',
    ].includes(scenario)
    try {
      const result = await consentToSyntheticWorkspace({
        tui,
        deadline: Date.now() + 2000,
        fakeApiKey: scenario === 'stop before API consent' ? undefined : key,
        requestCount: () => requests,
        sendInput: async (action, bytes) => {
          inputs.push({ action, bytes })
          if (action === 'terminal-readiness')
            tui.output = Buffer.concat([tui.output, Buffer.from('\x1b[>4;2m')])
          if (action === 'select-native-workspace-consent')
            tui.output = Buffer.concat([tui.output, Buffer.from(workspace(true))])
          if (action === 'confirm-native-workspace-consent')
            tui.output = Buffer.concat([
              tui.output,
              Buffer.from(api(false, scenario === 'different key')),
            ])
          if (action === 'select-native-api-key-consent') {
            assert.deepEqual(bytes, [27, 91, 65])
            selection = setTimeout(() => {
              tui.output = Buffer.concat([
                tui.output,
                Buffer.from(
                  scenario === 'repainted selection'
                    ? api(true) + api(false)
                    : scenario === 'replaced prompt'
                      ? clear + 'Allow tool execution?\r\n❯ Yes\r\n'
                      : scenario === 'retained prompt after navigation'
                        ? api(true) + 'Allow tool execution?\r\n❯ Yes\r\n'
                        : api(true),
                ),
              ])
              if (scenario === 'retained prompt during confirmation delay')
                repaint = setTimeout(() => {
                  tui.output = Buffer.concat([
                    tui.output,
                    Buffer.from('Allow tool execution?\r\n❯ Yes\r\n'),
                  ])
                }, 40)
              if (scenario === 'request before confirmation') requests++
              if (scenario === 'exited selector') tui.nativeExit = { code: 0 }
            }, 20)
          }
          if (action === 'confirm-native-api-key-consent') {
            assert.equal(confirmed, true)
            if (scenario !== 'stale acknowledgement')
              tui.output = Buffer.concat([
                tui.output,
                Buffer.from(
                  scenario === 'delayed native selection'
                    ? clear + 'Allow tool execution?\r\n❯ Yes\r\n'
                    : clear,
                ),
              ])
            if (scenario === 'clear then exit')
              repaint = setTimeout(() => {
                tui.nativeExit = { code: 0 }
              }, 20)
          }
        },
      })
      if (scenario === 'stop before API consent') {
        assert.equal(result.apiKeyApproved, false)
        assert.equal(result.progressedBeyondApiKeyConsent, undefined)
      } else {
        assert.equal(scenario, 'delayed native selection')
        assert.equal(result.apiKeyApproved, true)
        assert.equal(result.progressedBeyondApiKeyConsent, true)
      }
    } catch (error) {
      if (['delayed native selection', 'stop before API consent'].includes(scenario)) throw error
      assert.match(error.message, /key|consent|selector|request|exited/i)
    } finally {
      clearTimeout(selection)
      clearTimeout(repaint)
    }
    assert.equal(
      inputs.filter(({ action }) => action === 'confirm-native-api-key-consent').length,
      confirmed ? 1 : 0,
    )
    assert.ok(
      inputs.every(({ action }) =>
        [
          'terminal-readiness',
          'select-native-workspace-consent',
          'confirm-native-workspace-consent',
          'select-native-api-key-consent',
          'confirm-native-api-key-consent',
        ].includes(action),
      ),
    )
  })
}

test('fixture environment exposes only isolated config and does not inherit credentials or proxies', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'holi-claude-env-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const env = isolatedEnvironment({ root, home: join(root, 'home'), config: join(root, 'config') })
  assert.equal(env.HOME, join(root, 'home'))
  assert.equal(env.CLAUDE_CONFIG_DIR, join(root, 'config'))
  assert.equal(env.PATH, '/usr/bin:/bin')
  assert.equal('ANTHROPIC_API_KEY' in env, false)
  assert.equal('HTTPS_PROXY' in env, false)
})

test('native delivery rejects unknown document modes and unbounded runs before launch', async () => {
  await assert.rejects(runClaudeNativeDeliveryAcceptance({ mode: 'unknown' }), TypeError)
  for (const timeout of [0, NaN, Infinity, 90001]) {
    await assert.rejects(
      runClaudeNativeDeliveryAcceptance({
        mode: 'document-session',
        install: '/missing',
        artifactDirectory: '/missing',
        timeout,
      }),
    )
  }
})

for (const scenario of [
  'interruption and recovery',
  'later selector',
  'selector during draft clearing',
  'missing cancellation closure',
  'recovery failure',
  'wrong newest user',
]) {
  test(
    `public native controller observes ${scenario}`,
    { skip: process.platform !== 'darwin', timeout: 25000 },
    async (t) => {
      const root = await mkdtemp(join(tmpdir(), 'holi-claude-interaction-'))
      t.after(() => rm(root, { recursive: true, force: true }))
      const install = join(root, 'install')
      const packages = join(install, 'node_modules', '@anthropic-ai')
      const wrapper = join(packages, 'claude-code')
      const native = join(packages, `claude-code-darwin-${process.arch}`)
      await mkdir(wrapper, { recursive: true })
      await mkdir(native)
      await writeFile(
        join(wrapper, 'package.json'),
        JSON.stringify({
          name: '@anthropic-ai/claude-code',
          version: '2.1.319',
          bin: { claude: 'bin/claude.exe' },
        }),
      )
      await writeFile(
        join(native, 'package.json'),
        JSON.stringify({
          name: `@anthropic-ai/claude-code-darwin-${process.arch}`,
          version: '2.1.319',
          os: ['darwin'],
          cpu: [process.arch],
        }),
      )
      const producer = function (scenario) {
        const http = require('node:http')
        const clear = '\x1b[2J\x1b[H'
        const workspace = (yes) =>
          clear +
          'Quick safety check: Is this a project you created or one you trust?\r\n' +
          (yes
            ? '  No, exit\r\n❯ Yes, I trust this folder'
            : '❯ No, exit\r\n  Yes, I trust this folder')
        const api = (yes) =>
          clear +
          'Detected a custom API key in your environment\r\nANTHROPIC_API_KEY: sk-ant-...' +
          process.env.ANTHROPIC_API_KEY.slice(-20) +
          '\r\nDo you want to use this API key?\r\n' +
          (yes ? '❯ Yes\r\n  No (recommended)' : '  Yes\r\n❯ No (recommended)') +
          '\r\nEnter to confirm · Esc to cancel'
        const selector = () =>
          process.stdout.write(
            clear + 'Allow tool execution?\r\n❯ 1. Yes\r\n  2. No\r\nEnter to confirm',
          )
        let stage = 'negotiation',
          pending = '',
          draft = '',
          cursor = 0,
          count = 0,
          held,
          completedText = ''
        const editor = () =>
          process.stdout.write(
            clear +
              'Claude Code v2.1.319\r\n' +
              completedText +
              'Auto mode lets Claude handle permission prompts automatically.\r\n' +
              '─'.repeat(60) +
              '\r\n❯ ' +
              draft +
              '\r\n' +
              '─'.repeat(60) +
              '\r\n⏵⏵ auto mode on (shift+tab to cycle) · ← for agents',
          )
        const submit = () => {
          const prompt = draft
          draft = ''
          cursor = 0
          count++
          const messages =
            count === 1
              ? [
                  {
                    role: 'user',
                    content: [
                      { type: 'text', text: '<system-reminder>Fixture metadata</system-reminder>' },
                      { type: 'text', text: prompt },
                    ],
                  },
                ]
              : [
                  { role: 'user', content: 'f held-open cancellation' },
                  { role: 'assistant', content: 'Interrupted' },
                  ...(scenario === 'wrong newest user'
                    ? [
                        { role: 'user', content: 'f native recovery' },
                        { role: 'assistant', content: 'Old turn' },
                      ]
                    : []),
                  {
                    role: 'user',
                    content:
                      scenario === 'wrong newest user'
                        ? 'wrong recovery'
                        : [
                            { type: 'text', text: '[Request interrupted by user]\n' },
                            { type: 'text', text: prompt },
                          ],
                  },
                ]
          messages.push({ role: 'system', content: 'Synthetic native environment' })
          const request = http.request(
            process.env.ANTHROPIC_BASE_URL + '/v1/messages',
            {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
            },
            (response) => {
              response.on('data', () => {
                if (count === 1)
                  process.stdout.write(clear + 'Synthetic response underway.\r\nEsc to interrupt')
              })
              response.on('end', () => {
                if (count > 1) {
                  if (scenario === 'recovery failure') process.exit(1)
                  completedText = 'Fixture response.\r\n'
                  editor()
                }
              })
            },
          )
          request.on('error', () => {})
          request.end(
            JSON.stringify({
              model: scenario === 'recovery failure' && count > 1 ? '' : 'fixture',
              stream: true,
              messages,
            }),
          )
          if (count === 1) held = request
        }
        process.stdout.write(workspace(false) + '\x1b[?u\x1b[c\x1b[>0q')
        process.stdin.on('data', (bytes) => {
          pending += bytes.toString()
          if (stage === 'negotiation') {
            const end = pending.indexOf('holi-fixture(1)\x1b\\')
            if (end < 0) return
            pending = pending.slice(end + 'holi-fixture(1)\x1b\\'.length)
            stage = 'workspace-no'
            process.stdout.write('\x1b[>4;2m')
          }
          while (pending) {
            if (stage === 'workspace-no' || stage === 'api-no') {
              if (pending.length < 3) return
              const arrow = pending.slice(0, 3)
              pending = pending.slice(3)
              if (stage === 'workspace-no' && arrow === '\x1b[B') {
                stage = 'workspace-yes'
                process.stdout.write(workspace(true))
              } else if (stage === 'api-no' && arrow === '\x1b[A') {
                stage = 'api-yes'
                process.stdout.write(api(true))
              } else process.exit(2)
              continue
            }
            const char = pending[0]
            pending = pending.slice(1)
            if (stage === 'workspace-yes' && char === '\r') {
              stage = 'api-no'
              process.stdout.write(api(false))
            } else if (stage === 'api-yes' && char === '\r') {
              stage = 'editor'
              if (scenario === 'later selector') selector()
              else editor()
            } else if (stage === 'editor') {
              if (char === '\r') submit()
              else if (char === '\x1b') {
                if (scenario !== 'missing cancellation closure') held.destroy()
                editor()
              } else if (char === '\x03') {
                draft = ''
                cursor = 0
                if (scenario === 'selector during draft clearing') selector()
                else editor()
              } else if (char === '\x01') cursor = 0
              else {
                draft = draft.slice(0, cursor) + char + draft.slice(cursor)
                cursor++
                editor()
              }
            } else process.exit(3)
          }
        })
      }
      const startupDelay = scenario === 'wrong newest user' ? 'sleep 3\n' : ''
      const binary = join(native, 'claude')
      const producerPath = join(native, 'producer.cjs')
      await writeFile(
        producerPath,
        '(' + producer.toString() + ')(' + JSON.stringify(scenario) + ')',
      )
      await writeFile(
        binary,
        `#!/bin/sh\nif [ "$1" = "--version" ]; then ${startupDelay}printf "2.1.319 (Claude Code)\\n"; exit 0; fi\nif [ "$1" = "--help" ]; then ${startupDelay}printf "Constructed producer\\n"; exit 0; fi\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(producerPath)}\n`,
      )
      await chmod(binary, 0o700)
      const result = await runClaudeNativeTuiFixture({
        install: relative(process.cwd(), install),
        version: '2.1.319',
        artifactDirectory: join(root, 'artifacts'),
        timeout: 15000,
      })
      const why =
        JSON.stringify(result) +
        '\n' +
        (await readFile(join(root, 'artifacts', 'terminal-output.bin'), 'utf8')).slice(-4000)
      assert.equal(result.outcome, 'unverified', why)
      assert.equal(result.nativeLaunched, true, why)
      assert.equal(result.workspaceConsent?.apiKeyApproved, true, why)
      assert.deepEqual(result.ownership, {
        currentSession: null,
        checkpoints: [],
        targets: [],
      })
      assert.equal(result.cleanup.runtimeRemoved, true, why)
      assert.equal(result.cleanup.serverClosed, true, why)
      assert.ok(result.cleanup.processes.length > 0, why)
      assert.ok(
        result.cleanup.processes.every((process) => process.drained),
        why,
      )
      assert.equal(
        result.postConsent?.outcome === 'verified',
        scenario === 'interruption and recovery',
        why,
      )
      const actions = result.inputs.map(({ action }) => action)
      if (scenario === 'later selector') {
        assert.equal(actions.includes('type-held-open-prompt'), false, why)
        assert.equal(result.nativeRequests, 0, why)
      } else if (scenario === 'missing cancellation closure') {
        assert.equal(actions.includes('cancel-held-open-response'), true, why)
        assert.equal(actions.includes('type-disposable-draft'), false, why)
      } else if (scenario === 'selector during draft clearing') {
        assert.equal(actions.includes('clear-disposable-draft'), true, why)
        assert.equal(actions.includes('type-recovery-prompt'), false, why)
      } else if (scenario === 'interruption and recovery') {
        assert.equal(result.postConsent.firstPrompt.text, 'f held-open cancellation', why)
        assert.equal(result.postConsent.cancellation.closed, true, why)
        assert.equal(result.postConsent.recovery.text, 'f native recovery', why)
        assert.equal(result.postConsent.recovery.completed, true, why)
        assert.equal(result.nativeRequests, 2, why)
        assert.ok(
          result.inputs.every(
            ({ delivery, outputOffset }) =>
              delivery === 'delivered' && Number.isInteger(outputOffset),
          ),
          why,
        )
      } else {
        assert.equal(actions.includes('submit-recovery-prompt'), true, why)
      }
      const persisted = JSON.parse(await readFile(join(root, 'artifacts', 'receipt.json'), 'utf8'))
      assert.deepEqual(persisted.postConsent, result.postConsent)
    },
  )
}
