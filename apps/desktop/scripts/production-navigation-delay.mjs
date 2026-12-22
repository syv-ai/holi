export function installProductionNavigationDelay(ipcMain, options = {}) {
  const originalHandle = ipcMain.handle
  const maxGates = 8
  const maxLifetimeMs = 30_000
  const gates = new Map()
  const key = options.globalKey
  let nextToken = 0
  let closed = false
  let captured = false

  const restore = () => {
    if (!captured && ipcMain.handle !== originalHandle) ipcMain.handle = originalHandle
  }
  const finish = (gate, error) => {
    clearTimeout(gate.timer)
    gates.delete(gate.token)
    gate.release(error)
  }
  const arm = (selector) => {
    if (closed) throw new Error('navigation delay is closed')
    if (gates.size >= maxGates) throw new Error('navigation delay capacity exceeded')
    if (
      !selector ||
      typeof selector.remote !== 'string' ||
      !/^[^/]+\/[^/]+$/.test(selector.remote) ||
      !['agent.terminals', 'agent.open'].includes(selector.operation) ||
      (selector.operation === 'agent.open' &&
        (typeof selector.sessionId !== 'string' || selector.sessionId.length === 0))
    )
      throw new TypeError('invalid navigation selector')
    const token = `navigation-${++nextToken}`
    let markHeld
    let release
    let rejectWait
    const gate = {
      token,
      selector: {
        remote: selector.remote,
        operation: selector.operation,
        ...(selector.operation === 'agent.open' ? { sessionId: selector.sessionId } : {}),
      },
      held: false,
      timer: null,
      heldPromise: new Promise((resolve, reject) => {
        markHeld = resolve
        rejectWait = reject
      }),
      rejectWait: (error) => rejectWait(error),
      release: (error) => {
        release(error)
      },
    }
    gate.heldPromise.catch(() => {})
    gate.timer = setTimeout(() => {
      const error = new Error('navigation delay expired')
      if (!gate.held) rejectWait(error)
      finish(gate)
    }, maxLifetimeMs)
    gate.release = (error) => {
      if (!gate.held) rejectWait(error ?? new Error('navigation delay released before hold'))
      release(error)
    }
    gate.delivery = new Promise((resolve) => {
      release = resolve
    })
    gate.markHeld = (receipt) => {
      gate.held = true
      markHeld(receipt)
    }
    gates.set(token, gate)
    return token
  }
  const waitHeld = (token) => {
    const gate = gates.get(token)
    if (!gate) return Promise.reject(new Error('unknown navigation token'))
    return gate.heldPromise
  }
  const release = (token) => {
    const gate = gates.get(token)
    if (!gate) throw new Error('unknown navigation token')
    if (!gate.held) throw new Error('navigation result is not held')
    finish(gate)
  }
  const close = async () => {
    if (closed) return
    closed = true
    restore()
    for (const gate of [...gates.values()]) finish(gate)
    if (key && globalThis[key] === controller) delete globalThis[key]
  }
  const controller = { arm, waitHeld, release, close }

  ipcMain.handle = function (channel, listener, ...registrationArgs) {
    if (channel !== 'holi:trpc' || captured) {
      return Reflect.apply(originalHandle, this, [channel, listener, ...registrationArgs])
    }
    captured = true
    const wrapped = async function (...args) {
      const operation = args[1]
      let params
      try {
        params =
          typeof operation?.input?.paramsJson === 'string'
            ? JSON.parse(operation.input.paramsJson)
            : null
      } catch {
        params = null
      }
      const agentOperation =
        operation?.path === 'cap.run' &&
        operation.type === 'mutation' &&
        typeof operation.input?.name === 'string' &&
        ['agent.terminals', 'agent.open'].includes(operation.input.name)
          ? operation.input.name
          : null
      const gate =
        agentOperation &&
        [...gates.values()].find(
          (candidate) =>
            !candidate.held &&
            candidate.selector.remote === operation.input?.remote &&
            candidate.selector.operation === agentOperation &&
            (agentOperation !== 'agent.open' || candidate.selector.sessionId === params?.attach),
        )
      let result
      try {
        result = await Reflect.apply(listener, this, args)
      } catch (error) {
        if (gate) {
          clearTimeout(gate.timer)
          gates.delete(gate.token)
          gate.rejectWait(error)
        }
        throw error
      }
      if (result?.ok === false && gate) {
        clearTimeout(gate.timer)
        gates.delete(gate.token)
        gate.rejectWait(new Error('navigation request was denied'))
      }
      if (
        closed ||
        !operation ||
        !agentOperation ||
        !operation.input ||
        typeof operation.input.remote !== 'string'
      )
        return result
      if (!gate || gate.held || !result?.ok || result.data === undefined) return result
      let receipt
      if (
        agentOperation === 'agent.terminals' &&
        Array.isArray(result.data) &&
        result.data.some((terminal) => typeof terminal?.id === 'string')
      ) {
        receipt = { remote: operation.input.remote, operation: agentOperation }
      } else if (
        agentOperation === 'agent.open' &&
        result.data?.ok === true &&
        typeof result.data.terminalId === 'string'
      ) {
        receipt = {
          remote: operation.input.remote,
          operation: agentOperation,
          sessionId: params.attach,
          terminalId: result.data.terminalId,
        }
      }
      if (!receipt) return result
      gate.markHeld(receipt)
      const error = await gate.delivery
      return error ? Promise.reject(error) : result
    }
    try {
      const registration = Reflect.apply(originalHandle, this, [
        channel,
        wrapped,
        ...registrationArgs,
      ])
      ipcMain.handle = originalHandle
      return registration
    } catch (error) {
      ipcMain.handle = originalHandle
      throw error
    }
  }

  if (key) globalThis[key] = controller
  return controller
}

export function createProductionNavigationDelay(inspector) {
  const globalKey = `__holiNavigationDelay_${Math.random().toString(36).slice(2)}`
  let installed = false
  const command = (method, ...args) =>
    inspector.evaluate(
      `globalThis[${JSON.stringify(globalKey)}][${JSON.stringify(method)}](${args
        .map((arg) => JSON.stringify(arg))
        .join(',')})`,
    )
  return {
    async install() {
      if (installed) throw new Error('navigation delay already installed')
      const installSource = `(${installProductionNavigationDelay.toString()})(require('electron').ipcMain,{globalKey:${JSON.stringify(globalKey)}})`
      await inspector.evaluate(installSource)
      installed = true
    },
    arm: (selector) => command('arm', selector),
    waitHeld: (token) => command('waitHeld', token),
    release: (token) => command('release', token),
    close: async () => {
      if (installed) await command('close')
      installed = false
    },
  }
}
