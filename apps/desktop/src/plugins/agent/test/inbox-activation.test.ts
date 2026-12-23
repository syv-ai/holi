import { A, B, adapters, deferred, nestedErrors, rig } from './activation-fixture'

import { chmod, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PRESETS } from '../main/harness/record'
import { workLogPath } from '../main/inbox/work-log'
import { CapabilityError } from '../../../main/plugin-api'

describe('activation-owned inbox writes', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  })

  it.each(['notify', 'log', 'dismiss', 'seen'] as const)(
    'joins admitted %s writes before teardown and replacement',
    async (operation) => {
      const { host, enter, call, capabilities, machineCall, roots, sent } = await rig(
        undefined,
        undefined,
        true,
      )
      await enter(A)
      if (operation === 'dismiss' || operation === 'seen') {
        expect((await machineCall(A, 'agent', 'notify', 'Seed', 'Existing')).status).toBe(200)
      }
      const view = (await call(A, 'agent.inbox')) as { entries: { id: string }[] }
      const first = deferred()
      const releaseFirst = deferred()
      adapters.writeGates.push({
        fragment:
          operation === 'log'
            ? `${roots[A]}/.holi/state/log/`
            : `${roots[A]}/.holi/state/inbox.local.json.tmp`,
        entered: first.resolve,
        wait: releaseFirst.promise,
      })
      const second = deferred()
      const releaseSecond = deferred()
      adapters.writeGateReleases.push(releaseFirst.resolve, releaseSecond.resolve)
      if (operation === 'notify') {
        adapters.writeGates.push({
          fragment: `${roots[A]}/.holi/state/log/`,
          entered: second.resolve,
          wait: releaseSecond.promise,
        })
      }
      const invocation =
        operation === 'notify'
          ? machineCall(A, 'agent', 'notify', 'Shared notice', 'Same content')
          : operation === 'log'
            ? machineCall(A, 'agent', 'log', 'Held log mutation')
            : capabilities.dispatch({
                door: 'ui',
                remote: A,
                name: operation === 'dismiss' ? 'agent.inboxDismiss' : 'agent.inboxSeen',
                params: operation === 'dismiss' ? { id: view.entries[0]!.id } : {},
              })
      await Promise.race([
        first.promise,
        invocation.then((result) => {
          throw new Error(
            `inbox ${operation} completed before native write admission: ${JSON.stringify(result)}`,
          )
        }),
      ])
      await enter(B)
      let invocationSettled = false
      void invocation.then(
        () => {
          invocationSettled = true
        },
        () => {
          invocationSettled = true
        },
      )
      const inboxEventsAtStop = sent.filter(
        (event) => event.remote === A && event.name === 'inbox',
      ).length
      let stopSettled = false
      const stopping = host.stop(A).then(
        () => {
          stopSettled = true
        },
        (error) => {
          stopSettled = true
          throw error
        },
      )
      await new Promise((resolve) => setImmediate(resolve))
      expect(stopSettled).toBe(false)
      const bNotify = machineCall(B, 'agent', 'notify', 'Shared notice', 'Same content')
      await expect(bNotify).resolves.toMatchObject({ status: 200 })
      const replacement = enter(A)
      let replacementSettled = false
      void replacement.then(
        () => {
          replacementSettled = true
        },
        () => {
          replacementSettled = true
        },
      )
      await new Promise((resolve) => setImmediate(resolve))
      expect(replacementSettled).toBe(false)
      if (operation === 'notify') {
        releaseFirst.resolve()
        await second.promise
        expect(invocationSettled).toBe(false)
        expect(stopSettled).toBe(false)
        expect(replacementSettled).toBe(false)
        releaseSecond.resolve()
      } else {
        releaseFirst.resolve()
      }
      const nativeResult = await invocation
      if (operation === 'notify' || operation === 'log')
        expect(nativeResult).toMatchObject({ status: 200 })
      else expect(nativeResult).toMatchObject({ value: expect.anything() })
      const logPath = join(roots[A], workLogPath(new Date()))
      if (operation === 'notify') {
        const inboxFile = JSON.parse(
          await readFile(join(roots[A], '.holi/state/inbox.local.json'), 'utf8'),
        ) as { entries: { id: string; title: string; line: string }[]; seen: string | null }
        expect(inboxFile.entries).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ title: 'Shared notice', line: 'Same content' }),
          ]),
        )
        expect(await readFile(logPath, 'utf8')).toContain('Shared notice: Same content')
      } else if (operation === 'log') {
        expect(await readFile(logPath, 'utf8')).toContain('Held log mutation')
      } else if (operation === 'dismiss' || operation === 'seen') {
        const inboxFile = JSON.parse(
          await readFile(join(roots[A], '.holi/state/inbox.local.json'), 'utf8'),
        ) as { entries: { id: string }[]; seen: string | null }
        if (operation === 'dismiss')
          expect(inboxFile.entries.map((entry) => entry.id)).not.toContain(view.entries[0]!.id)
        else expect(inboxFile.seen).not.toBeNull()
      }
      await stopping
      await replacement
      expect(invocationSettled).toBe(true)
      expect(stopSettled).toBe(true)
      expect(replacementSettled).toBe(true)
      expect(sent.filter((event) => event.remote === A && event.name === 'inbox')).toHaveLength(
        inboxEventsAtStop,
      )
      expect(await call(B, 'agent.inbox')).toMatchObject({
        entries: [expect.objectContaining({ title: 'Shared notice', line: 'Same content' })],
      })
      expect(await call(A, 'agent.inbox')).toMatchObject({ entries: expect.any(Array) })
      if (operation === 'notify') {
        const durable = JSON.parse(
          await readFile(join(roots[A], '.holi/state/inbox.local.json'), 'utf8'),
        ) as { entries: { title: string }[] }
        expect(durable.entries.filter((entry) => entry.title === 'Shared notice')).toHaveLength(1)
      }
    },
  )

  it.each(['notify', 'log', 'dismiss', 'seen'] as const)(
    'retains delayed native %s failure on the original activation',
    async (operation) => {
      const { host, enter, call, capabilities, machineCall, roots, setActive, expectFailedDrain } =
        await rig(undefined, undefined, true)
      await enter(A)
      await enter(B)
      setActive(A)
      if (operation === 'dismiss' || operation === 'seen')
        expect((await machineCall(A, 'agent', 'notify', 'Seed', 'Existing')).status).toBe(200)
      const view = (await call(A, 'agent.inbox')) as { entries: { id: string }[] }
      const entered = deferred()
      const release = deferred()
      const nativeFailure = new Error(`delayed ${operation} write failed`)
      const isLog = operation === 'log'
      adapters.writeGates.push({
        fragment: isLog
          ? `${roots[A]}/.holi/state/log/`
          : `${roots[A]}/.holi/state/inbox.local.json.tmp`,
        entered: entered.resolve,
        wait: release.promise,
        error: nativeFailure,
      })
      adapters.writeGateReleases.push(release.resolve)
      const invocation =
        operation === 'notify'
          ? machineCall(A, 'agent', 'notify', 'Failure', 'Expected')
          : operation === 'log'
            ? machineCall(A, 'agent', 'log', 'Failure expected')
            : capabilities.dispatch({
                door: 'ui',
                remote: A,
                name: operation === 'dismiss' ? 'agent.inboxDismiss' : 'agent.inboxSeen',
                params: operation === 'dismiss' ? { id: view.entries[0]!.id } : {},
              })
      const observedInvocation = invocation.then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      )
      await entered.promise
      if (!isLog) await writeFile(join(roots[A], '.holi/settings/app.yaml'), 'agentInbox: false\n')
      expectFailedDrain()
      const stopping = host.stop(A).then(
        () => ({ error: new Error('vault stop unexpectedly succeeded') }),
        (error: unknown) => ({ error }),
      )
      await new Promise((resolve) => setImmediate(resolve))
      setActive(B)
      await expect(
        machineCall(B, 'agent', 'notify', 'B remains live', 'yes'),
      ).resolves.toMatchObject({ status: 200 })
      let replacementSettled = false
      const replacement = enter(A).then(
        () => {
          replacementSettled = true
          return undefined
        },
        (error: unknown) => {
          replacementSettled = true
          return error
        },
      )
      await new Promise((resolve) => setImmediate(resolve))
      expect(replacementSettled).toBe(false)
      release.resolve()
      const [result, failureResult, replacementFailure] = await Promise.all([
        observedInvocation,
        stopping,
        replacement,
      ])
      if (operation === 'notify' || operation === 'log') {
        expect(result).toHaveProperty('value.status', 422)
        expect((result as { value: { body: string } }).value.body).toContain(nativeFailure.message)
      } else {
        expect(result).toHaveProperty('error')
        expect((result as { error: unknown }).error).toBeInstanceOf(Error)
      }
      const failure = failureResult.error
      expect(replacementFailure).toBe(failure)
      expect(failure).toBeInstanceOf(AggregateError)
      expect((failure as Error).message).toBe('plugins in fixture/a failed to stop')
      expect(nestedErrors(failure)).toContain(nativeFailure)
      const repeatedStop = host.stop(A).then(
        () => ({ error: new Error('repeated stop unexpectedly succeeded') }),
        (error: unknown) => ({ error }),
      )
      const repeatedEnter = enter(A).then(
        () => ({ error: new Error('replacement unexpectedly succeeded') }),
        (error: unknown) => ({ error }),
      )
      const [sameStop, sameEnter] = await Promise.all([repeatedStop, repeatedEnter])
      expect(sameStop.error).toBe(failure)
      expect(sameEnter.error).toBe(failure)
      expect(await call(B, 'agent.inbox')).toMatchObject({
        entries: [expect.objectContaining({ title: 'B remains live', line: 'yes' })],
      })
    },
  )

  it('persists an admitted notify but suppresses its native banner after stop', async () => {
    const { host, enter, machineCall, roots, notifications } = await rig(undefined, undefined, true)
    await enter(A)
    const entered = deferred()
    const release = deferred()
    adapters.writeGates.push({
      fragment: `${roots[A]}/.holi/state/inbox.local.json.tmp`,
      entered: entered.resolve,
      wait: release.promise,
    })
    adapters.writeGateReleases.push(release.resolve)
    const notification = machineCall(A, 'agent', 'notify', 'Admitted', 'Still durable')
    const observed = notification.then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    )
    await entered.promise
    const stopping = host.stop(A)
    await new Promise((resolve) => setImmediate(resolve))
    release.resolve()
    await expect(notification).resolves.toMatchObject({ status: 200 })
    await stopping
    const inbox = JSON.parse(
      await readFile(join(roots[A], '.holi/state/inbox.local.json'), 'utf8'),
    ) as { entries: { title: string; line: string }[] }
    expect(inbox.entries).toContainEqual(
      expect.objectContaining({ title: 'Admitted', line: 'Still durable' }),
    )
    expect(await readFile(join(roots[A], workLogPath(new Date())), 'utf8')).toContain(
      'Admitted: Still durable',
    )
    expect(notifications).toHaveLength(0)
    await expect(observed).resolves.toMatchObject({ value: { status: 200 } })
  })

  it('does not poison teardown when notify persistence succeeds but its best-effort work log fails', async () => {
    const { host, enter, call, machineCall, roots } = await rig(undefined, undefined, true)
    await enter(A)
    const logError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const entered = deferred()
    const release = deferred()
    const logFailure = new Error('best-effort work log failed')
    adapters.writeGates.push({
      fragment: `${roots[A]}/.holi/state/log/`,
      entered: entered.resolve,
      wait: release.promise,
      error: logFailure,
    })
    adapters.writeGateReleases.push(release.resolve)
    const notification = machineCall(A, 'agent', 'notify', 'Durable', 'Inbox entry')
    await entered.promise
    let stopSettled = false
    const stopping = host.stop(A).then(() => {
      stopSettled = true
    })
    await new Promise((resolve) => setImmediate(resolve))
    expect(stopSettled).toBe(false)
    release.resolve()
    const [notifyResult] = await Promise.all([notification, stopping])
    expect(notifyResult).toMatchObject({ status: 200 })
    expect(logError.mock.calls).toContainEqual([
      expect.stringContaining(workLogPath(new Date())),
      logFailure,
    ])
    expect(stopSettled).toBe(true)
    const inbox = JSON.parse(
      await readFile(join(roots[A], '.holi/state/inbox.local.json'), 'utf8'),
    ) as { entries: { title: string; line: string }[] }
    expect(inbox.entries).toContainEqual(
      expect.objectContaining({ title: 'Durable', line: 'Inbox entry' }),
    )
    await enter(A)
    expect(await call(A, 'agent.inbox')).toMatchObject({
      entries: [expect.objectContaining({ title: 'Durable', line: 'Inbox entry' })],
    })
  })

  it('refuses disabled notifications without poisoning teardown or creating effects', async () => {
    const { host, enter, machineCall, roots, notifications } = await rig(undefined, undefined, true)
    await enter(A)
    const settings = join(roots[A], '.holi/settings/app.yaml')
    await writeFile(settings, 'agentInbox: false\n')

    const refused = await machineCall(A, 'agent', 'notify', 'Disabled', 'No delivery')
    expect(refused.status).toBe(422)
    expect(refused.body).toContain('FORBIDDEN')
    const inboxPath = join(roots[A], '.holi/state/inbox.local.json')
    await expect(readFile(inboxPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(join(roots[A], workLogPath(new Date())), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    })
    expect(notifications).toHaveLength(0)

    await host.stop(A)
    await enter(A)
    await writeFile(settings, 'agentInbox: true\n')
    await expect(machineCall(A, 'agent', 'notify', 'Enabled', 'Delivered')).resolves.toMatchObject({
      status: 200,
    })
    await host.stop(A)
  })

  it('retains a FORBIDDEN-shaped admitted failure while settings disable inbox', async () => {
    const { host, enter, machineCall, roots, expectFailedDrain } = await rig(
      undefined,
      undefined,
      true,
    )
    await enter(A)
    const settings = join(roots[A], '.holi/settings/app.yaml')
    const entered = deferred()
    const release = deferred()
    const failure = new CapabilityError('FORBIDDEN', 'publication failed')
    adapters.writeGates.push({
      fragment: `${roots[A]}/.holi/state/inbox.local.json.tmp`,
      entered: entered.resolve,
      wait: release.promise,
      error: failure,
    })
    adapters.writeGateReleases.push(release.resolve)
    const pending = machineCall(A, 'agent', 'notify', 'Failure', 'Still fails')
    await entered.promise
    await writeFile(settings, 'agentInbox: false\n')
    expectFailedDrain()
    release.resolve()
    const result = await pending
    expect(result.status).toBe(422)
    expect(result.body).toContain(failure.message)
    await writeFile(settings, 'agentInbox: true\n')
    const stopFailure = await host.stop(A).then(
      () => undefined,
      (error: unknown) => error,
    )
    const enterFailure = await enter(A).then(
      () => undefined,
      (error: unknown) => error,
    )
    expect(stopFailure).toBeInstanceOf(AggregateError)
    expect(nestedErrors(stopFailure)).toContain(failure)
    expect(enterFailure).toBe(stopFailure)
  })

  it('cancels disabled publication without a phantom notice when re-enabled', async () => {
    const { host, enter, machineCall, roots, notifications, sent, call } = await rig(
      undefined,
      undefined,
      true,
    )
    await enter(A)
    const settings = join(roots[A], '.holi/settings/app.yaml')
    const entered = deferred()
    const release = deferred()
    adapters.writeGates.push({
      fragment: `${roots[A]}/.holi/state/inbox.local.json.tmp`,
      entered: entered.resolve,
      wait: release.promise,
    })
    adapters.writeGateReleases.push(release.resolve)
    const cleanupEntered = deferred()
    const releaseCleanup = deferred()
    adapters.removeGates.push({
      fragment: `${roots[A]}/.holi/state/inbox.local.json.tmp`,
      entered: cleanupEntered.resolve,
      wait: releaseCleanup.promise,
    })
    adapters.cleanupReleases.push(releaseCleanup.resolve)
    const eventsAtStart = sent.filter(
      (event) => event.remote === A && event.name === 'inbox',
    ).length
    const pending = machineCall(A, 'agent', 'notify', 'Cancelled', 'No phantom')
    await entered.promise
    await writeFile(settings, 'agentInbox: false\n')
    release.resolve()
    await cleanupEntered.promise
    await writeFile(settings, 'agentInbox: true\n')
    releaseCleanup.resolve()
    const refused = await pending
    expect(refused.status).toBe(422)
    expect(refused.body).toContain('FORBIDDEN')
    expect(notifications).toHaveLength(0)
    expect(sent.filter((event) => event.remote === A && event.name === 'inbox')).toHaveLength(
      eventsAtStart,
    )
    await host.stop(A)
    const inboxPath = join(roots[A], '.holi/state/inbox.local.json')
    await expect(readFile(inboxPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(join(roots[A], workLogPath(new Date())), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    })
    expect(notifications).toHaveLength(0)
    await enter(A)
    await expect(machineCall(A, 'agent', 'notify', 'Enabled', 'Reopened')).resolves.toMatchObject({
      status: 200,
    })
    expect(await call(A, 'agent.inbox')).toMatchObject({
      entries: [expect.objectContaining({ title: 'Enabled', line: 'Reopened' })],
    })
    expect(await readFile(join(roots[A], workLogPath(new Date())), 'utf8')).toContain(
      'Enabled: Reopened',
    )
    expect(sent.filter((event) => event.remote === A && event.name === 'inbox')).toHaveLength(
      eventsAtStart + 1,
    )
    await host.stop(A)
  })

  it.each(['dismiss', 'seen'] as const)(
    'cancels disabled %s publication without changing existing inbox state',
    async (operation) => {
      const { host, enter, machineCall, call, capabilities, roots, sent } = await rig(
        undefined,
        undefined,
        true,
      )
      await enter(A)
      await expect(machineCall(A, 'agent', 'notify', 'Seed', 'Existing')).resolves.toMatchObject({
        status: 200,
      })
      const initialView = (await call(A, 'agent.inbox')) as {
        entries: { id: string; title: string; line: string }[]
      }
      const initialFile = JSON.parse(
        await readFile(join(roots[A], '.holi/state/inbox.local.json'), 'utf8'),
      ) as { entries: { id: string; title: string; line: string }[]; seen: string | null }
      const initialLog = await readFile(join(roots[A], workLogPath(new Date())), 'utf8')
      const settings = join(roots[A], '.holi/settings/app.yaml')
      const entered = deferred()
      const release = deferred()
      adapters.writeGates.push({
        fragment: `${roots[A]}/.holi/state/inbox.local.json.tmp`,
        entered: entered.resolve,
        wait: release.promise,
      })
      adapters.writeGateReleases.push(release.resolve)
      const eventsBefore = sent.filter(
        (event) => event.remote === A && event.name === 'inbox',
      ).length
      const mutation = capabilities.dispatch({
        door: 'ui',
        remote: A,
        name: operation === 'dismiss' ? 'agent.inboxDismiss' : 'agent.inboxSeen',
        params: operation === 'dismiss' ? { id: initialView.entries[0]!.id } : {},
      })
      await entered.promise
      await writeFile(settings, 'agentInbox: false\n')
      release.resolve()
      await expect(mutation).resolves.toMatchObject({
        value: { entries: [], unread: 0 },
      })
      await writeFile(settings, 'agentInbox: true\n')
      await host.stop(A)
      await enter(A)
      expect(await call(A, 'agent.inbox')).toMatchObject({ entries: initialView.entries })
      expect(
        JSON.parse(await readFile(join(roots[A], '.holi/state/inbox.local.json'), 'utf8')),
      ).toEqual(initialFile)
      expect(await readFile(join(roots[A], workLogPath(new Date())), 'utf8')).toBe(initialLog)
      expect(sent.filter((event) => event.remote === A && event.name === 'inbox')).toHaveLength(
        eventsBefore,
      )
      await host.stop(A)
    },
  )

  it('fails closed when admitted notification callbacks exceed teardown deadline', async () => {
    const { host, enter, machineCall, roots, expectFailedDrain } = await rig(
      undefined,
      undefined,
      true,
    )
    await enter(A)
    const entered = deferred()
    const release = deferred()
    adapters.writeGates.push({
      fragment: `${roots[A]}/.holi/state/inbox.local.json.tmp`,
      entered: entered.resolve,
      wait: release.promise,
    })
    adapters.writeGateReleases.push(release.resolve)
    const pending = machineCall(A, 'agent', 'notify', 'Deadline', 'Still held')
    await entered.promise
    expectFailedDrain()
    const stopResult = host.stop(A).then(
      () => ({ error: new Error('stop unexpectedly succeeded') }),
      (error: unknown) => ({ error }),
    )
    const enterResult = enter(A).then(
      () => ({ error: new Error('replacement unexpectedly succeeded') }),
      (error: unknown) => ({ error }),
    )
    let bothSettled = false
    const bothResults = Promise.all([stopResult, enterResult]).then((results) => {
      bothSettled = true
      return results
    })
    await vi.waitFor(() => expect(bothSettled).toBe(true), { timeout: 10_000, interval: 100 })
    const [stop, replacement] = await bothResults
    expect(stop.error).toBeInstanceOf(AggregateError)
    expect(
      nestedErrors(stop.error).some(
        (error) =>
          error instanceof Error &&
          error.message === 'Agent callbacks did not finish before teardown timed out.',
      ),
    ).toBe(true)
    expect(replacement.error).toBe(stop.error)
    release.resolve()
    const lateResult = await pending
    expect(lateResult.status).toBe(200)
    expect(await readFile(join(roots[A], '.holi/state/inbox.local.json'), 'utf8')).toContain(
      'Deadline',
    )
    const repeatedStop = await host.stop(A).then(
      () => undefined,
      (error: unknown) => error,
    )
    expect(repeatedStop).toBe(stop.error)
    await expect(enter(A)).rejects.toBe(stop.error)
  })

  it('does not poison later teardown for invalid or not-open requests', async () => {
    const { host, enter, call, capabilities, machineCall, setActive } = await rig(
      undefined,
      undefined,
      true,
    )
    await enter(A)
    await expect(
      capabilities.dispatch({
        door: 'cli',
        remote: A,
        name: 'agent.notify',
        params: { title: '', line: 'invalid' },
      }),
    ).rejects.toThrow(/title/)
    setActive(B)
    await expect(
      capabilities.dispatch({ door: 'ui', remote: A, name: 'agent.inboxSeen', params: {} }),
    ).rejects.toThrow('vault-not-open')
    setActive(A)
    const accepted = await machineCall(A, 'agent', 'notify', 'Valid', 'Open now')
    expect(accepted.status).toBe(200)
    await host.stop(A)
    await enter(A)
    expect(await call(A, 'agent.inbox')).toMatchObject({
      entries: [expect.objectContaining({ title: 'Valid', line: 'Open now' })],
    })
  })
})

it('offers no session to open on a notice from a run the Pi launcher started', async () => {
  const { enter, call, runCall, userData } = await rig(undefined, undefined, true)
  const bin = join(userData, 'pi-notice-fixture')
  await writeFile(
    bin,
    `#!/usr/bin/env node
process.on('SIGTERM', () => process.exit(0))
process.stdin.resume()
`,
  )
  await chmod(bin, 0o755)
  await enter(A)
  const preset = PRESETS.find((item) => item.id === 'pi')!
  await call(A, 'agent.harnessSave', { harness: { ...preset, command: { bin, args: [] } } })
  const run = (await call(A, 'agent.launch', {
    provider: 'pi',
    name: 'Notice run',
    prompt: 'answer',
    tools: 'none',
    keep: true,
  })) as { ok: boolean; sessionId: string }
  expect(run.ok).toBe(true)

  for (const [job, title] of [
    [run.sessionId, 'From Pi'],
    ['abc12345', 'From Claude Code'],
  ] as const)
    expect((await runCall(A, job, 'agent', 'notify', title, 'Ready')).status).toBe(200)

  const { entries } = (await call(A, 'agent.inbox')) as {
    entries: { title: string; session?: string }[]
  }
  expect(Object.fromEntries(entries.map(({ title, session }) => [title, session]))).toEqual({
    'From Pi': undefined,
    'From Claude Code': 'abc12345',
  })
})
