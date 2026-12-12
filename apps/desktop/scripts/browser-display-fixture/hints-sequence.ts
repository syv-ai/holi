{
  const hintsChecks: string[] = []
  const runtimeErrors: string[] = []
  win.webContents.on('console-message', (_event, level, message) => {
    if (level >= 2) runtimeErrors.push(`host: ${message}`)
  })
  view.webContents.on('console-message', (_event, level, message) => {
    if (level >= 2) runtimeErrors.push(`page: ${message}`)
  })
  const hintMark = (name: string) => {
    hintsChecks.push(name)
    mark(name)
  }
  const page = view.webContents
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
  const pageEval = <T>(expression: string) => inPage<T>(view, expression)
  const pageNativePress = async (
    key: string,
    options: { shift?: boolean; meta?: boolean } = {},
  ) => {
    const before = await pageEval<number>(`(() => {
      if (!window.qaHintKeyUps) {
        window.qaHintKeyUps = 0
        window.addEventListener('keyup', event => {
          if (event.isTrusted) window.qaHintKeyUps++
        }, true)
      }
      return window.qaHintKeyUps
    })()`)
    const routedBefore = sent.length
    const keyCode = key.length === 1 ? key.toLowerCase() : key
    const modifiers = [
      ...(options.shift ? ['shift'] : []),
      ...(options.meta ? [process.platform === 'darwin' ? 'meta' : 'control'] : []),
    ]
    page.sendInputEvent({ type: 'keyDown', keyCode, modifiers })
    if (key.length === 1) page.sendInputEvent({ type: 'char', keyCode: key, modifiers })
    page.sendInputEvent({ type: 'keyUp', keyCode, modifiers })
    if (options.meta) {
      await until(
        () =>
          sent
            .slice(routedBefore)
            .some(
              (event) => event.name === 'key' && (event.payload as { key?: string }).key === key,
            ),
        `native shell shortcut ${key}`,
      )
      return
    }
    await until(
      async () => (await pageEval<number>('window.qaHintKeyUps')) > before,
      `trusted hint key ${key}`,
    )
  }
  const pressLabel = async (label: string) => {
    for (const key of label) await pageNativePress(key)
  }
  const hostNativePress = async (key: string) => {
    const before = await ui(`(() => {
      if (!window.qaHostKeyUps) {
        window.qaHostKeyUps = []
        window.addEventListener('keyup', event => {
          if (event.isTrusted)
            window.qaHostKeyUps.push({
              key: event.key,
              trusted: event.isTrusted,
              source: 'WebContents.sendInputEvent',
            })
        }, true)
      }
      return window.qaHostKeyUps.length
    })()`)
    const keyCode = key.length === 1 ? key.toLowerCase() : key
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode })
    if (key.length === 1) win.webContents.sendInputEvent({ type: 'char', keyCode: key })
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode })
    await until(
      async () => (await ui('window.qaHostKeyUps.length')) > before,
      `trusted host key ${key}`,
    )
  }
  const requestPageHints = async (selector = 'body') => {
    page.focus()
    await pageEval(
      `(() => { const target=document.querySelector(${JSON.stringify(selector)});target.tabIndex=-1;target.focus({preventScroll:true}) })()`,
    )
    await captureFrame(page)
    await pageNativePress('Escape')
    await pageNativePress('f')
  }
  const hostHintCount = () =>
    ui(`document.querySelectorAll('[data-host-hints] [data-hint-key]').length`)
  const hintFrames = join(evidence, 'hints-frames')
  mkdirSync(hintFrames, { recursive: true })
  let recordingHints = false
  let hintFrame = 0
  let hintRecordingError: unknown
  let consecutiveCaptureFailures = 0
  const captureWarnings: string[] = []
  let hintRecorder: Promise<void> | undefined
  const startHintRecording = () => {
    recordingHints = true
    hintRecorder = (async () => {
      while (recordingHints && hintFrame < 2400) {
        try {
          const image = await page.capturePage()
          consecutiveCaptureFailures = 0
          if (!image.isEmpty())
            writeFileSync(
              join(hintFrames, `${String(hintFrame++).padStart(5, '0')}.png`),
              image.toPNG(),
            )
        } catch (error) {
          const missingFrame =
            error instanceof Error &&
            (error.name === 'UnknownVizError' || error.message === 'UnknownVizError')
          if (missingFrame && !page.isDestroyed() && ++consecutiveCaptureFailures <= 8) {
            if (captureWarnings.length < 32) captureWarnings.push(error.message)
            await wait(125)
            continue
          }
          hintRecordingError = error
          break
        }
        await wait(125)
      }
      recordingHints = false
    })()
  }
  const stopHintRecording = async () => {
    recordingHints = false
    await hintRecorder
    if (hintRecordingError) throw hintRecordingError
  }
  await ui('qa.setVim(true)')
  await wait(700)
  await requestPageHints()
  await until(async () => (await hostHintCount()) > 0, 'mixed host and native page hints')
  startHintRecording()
  const hostLabels = await ui(
    `Array.from(document.querySelectorAll('[data-host-hints] [data-hint-key]')).map(e=>({key:e.getAttribute('data-hint-key'),label:e.getAttribute('data-hint-target')}))`,
  )
  assert(hostLabels.length > 0, 'HostHintLayer did not render shell chrome targets')
  await until(async () => (await pageOverlayCount()) > 0, 'closed-shadow page hint labels')
  const pageLabels = await pageLabelsFor(page)
  assert(pageLabels.length > 0, 'page-local closed-shadow labels missing')
  const sharedKeys = [
    ...hostLabels.map((item: any) => item.key),
    ...pageLabels.map((item: any) => item.key),
  ]
  assert.equal(
    new Set(sharedKeys).size,
    sharedKeys.length,
    'chrome and page targets share one label space',
  )
  assert(
    pageLabels.some((item: any) => item.key.length > 1),
    'fixture did not exercise multi-character hint keys',
  )
  assert(
    !pageLabels.some((item: any) =>
      /Disabled exclusion|Hidden exclusion|Occluded exclusion|Clipped exclusion|Transparent exclusion|Inert exclusion|Aria hidden exclusion|frame/i.test(
        item.label,
      ),
    ),
    'disabled, hidden, occluded, clipped or child-frame target was included',
  )
  hintMark('native-page-f-discovers-production-page-and-host-labels')

  const checkboxHint = pageLabels.find((item: any) => /Accept terms/.test(item.label))
  assert(checkboxHint, 'enabled native checkbox was not discovered')
  const switchHint = pageLabels.find((item: any) => /Alerts/.test(item.label))
  assert(switchHint, 'ARIA switch was not discovered')
  await pageEval(
    `window.qaControlEvents=[];document.querySelector('#trusted-check').addEventListener('click',e=>qaControlEvents.push({trusted:e.isTrusted,checked:e.currentTarget.checked}))`,
  )
  await pressLabel(checkboxHint.key)
  await until(
    async () => (await pageEval<any[]>('window.qaControlEvents')).length > 0,
    'trusted checkbox activation',
  )
  assert.deepEqual((await pageEval<any[]>('window.qaControlEvents')).at(-1), {
    trusted: true,
    checked: true,
  })
  hintMark('native-checkbox-and-aria-switch-discovery-with-trusted-activation')
  await requestPageHints()
  await until(async () => (await pageLabelsFor(page)).length > 0, 'fresh control activation labels')

  const button = (await pageLabelsFor(page)).find((item: any) => /Submit/.test(item.label))
  assert(button, 'native Submit target was not discoverable')
  await pageEval(
    `window.qaHintEvents=[];document.querySelector('#trusted-button').addEventListener('click',e=>qaHintEvents.push({type:'button',trusted:e.isTrusted}))`,
  )
  await pressLabel(button.key)
  await until(
    async () => (await pageEval<any[]>('window.qaHintEvents')).length > 0,
    'trusted native button click',
  )
  const buttonEvents = await pageEval<any[]>('window.qaHintEvents')
  assert.equal(
    buttonEvents.at(-1).trusted,
    true,
    'button action must be an actual trusted native click',
  )
  hintMark('page-label-activation-produces-trusted-native-button-click')

  await requestPageHints()
  await until(async () => (await pageLabelsFor(page)).length > 0, 'WAAPI movement hint session')
  await until(async () => (await hostHintCount()) > 0, 'host labels before WAAPI movement')
  await pageEval(
    `window.qaMoveAnimation=document.querySelector('#trusted-button').animate([{transform:'translateX(0px)'},{transform:'translateX(180px)'}],{duration:120,fill:'forwards'})`,
  )
  await until(
    async () => (await pageLabelsFor(page)).length === 0 && (await hostHintCount()) === 0,
    'WAAPI movement revokes page and host labels',
  )
  assert.equal((await pageEval<any[]>('window.qaHintEvents')).at(-1).trusted, true)
  await pageEval(`window.qaMoveAnimation.cancel()`)
  await wait(50)
  hintMark('waapi-target-movement-revokes-page-and-host-labels')

  for (const selector of ['#trusted-button', '#trusted-link']) {
    await requestPageHints(selector)
    await until(
      async () => (await pageLabelsFor(page)).length > 0,
      `focused ${selector} requests hints`,
    )
    const chosen = (await pageLabelsFor(page)).find((item: any) => /Submit/.test(item.label))
    assert(chosen)
    const before = (await pageEval<any[]>('window.qaHintEvents')).length
    await pressLabel(chosen.key)
    await until(
      async () => (await pageEval<any[]>('window.qaHintEvents')).length > before,
      `trusted activation from ${selector}`,
    )
    assert.equal((await pageEval<any[]>('window.qaHintEvents')).at(-1).trusted, true)
  }
  hintMark('body-button-link-focus-request-hints-with-trusted-activation')

  await requestPageHints()
  await until(async () => (await pageLabelsFor(page)).length > 0, 'delayed activation hints')
  const delayedTarget = (await pageLabelsFor(page)).find((item: any) => /Submit/.test(item.label))
  assert(delayedTarget)
  const clicksBeforeDelay = (await pageEval<any[]>('window.qaHintEvents')).length
  let releaseHintActivation!: () => void
  let hintActivationEntered!: () => void
  const activationEntered = new Promise<void>((resolve) => {
    hintActivationEntered = resolve
  })
  hintActivationGate = {
    wait: new Promise<void>((resolve) => {
      releaseHintActivation = resolve
    }),
    entered: hintActivationEntered,
  }
  try {
    await pressLabel(delayedTarget.key)
    await activationEntered
    const queued = hintUiCalls.filter((call) => call.name === 'browser.hints-activate').at(-1)!
      .params.owner
    await pageNativePress('Escape')
    assert.equal(
      (await pageLabelsFor(page)).length,
      0,
      'Escape did not synchronously retire the page snapshot',
    )
    await until(
      () =>
        hintUiCalls.some(
          (call) =>
            call.name === 'browser.hints-clear' &&
            call.params.request === queued.request &&
            call.params.nonce === queued.nonce &&
            call.params.attachment === queued.attachment,
        ),
      'selected host cancellation route clears exact request',
    )
    hintMark('native-escape-retires-delayed-action-and-routes-exact-host-cancellation')
  } finally {
    hintActivationGate = undefined
    releaseHintActivation()
  }
  await wait(300)
  assert.equal(
    (await pageEval<any[]>('window.qaHintEvents')).length,
    clicksBeforeDelay,
    'cancelled delayed activation clicked',
  )

  await ui('document.body.tabIndex=-1;document.body.focus()')
  await hostNativePress('f')
  await until(
    async () => (await pageLabelsFor(page)).length > 0,
    'host-origin Escape activation hints',
  )
  const hostEscapeTarget = (await pageLabelsFor(page)).find((item: any) =>
    /Submit/.test(item.label),
  )
  assert(hostEscapeTarget)
  const clicksBeforeHostEscape = (await pageEval<any[]>('window.qaHintEvents')).length
  let releaseHostEscape!: () => void
  let hostEscapeActivationEntered!: () => void
  const hostEscapeEntered = new Promise<void>((resolve) => {
    hostEscapeActivationEntered = resolve
  })
  hintActivationGate = {
    wait: new Promise<void>((resolve) => {
      releaseHostEscape = resolve
    }),
    entered: hostEscapeActivationEntered,
  }
  try {
    for (const key of hostEscapeTarget.key) await hostNativePress(key)
    await hostEscapeEntered
    const queued = hintUiCalls.filter((call) => call.name === 'browser.hints-activate').at(-1)!
      .params.owner
    const hostFocusBefore = await ui('document.activeElement?.tagName')
    await hostNativePress('Escape')
    const hostKeyEvidence = await ui('window.qaHostKeyUps.at(-1)')
    assert.deepEqual(hostKeyEvidence, {
      key: 'Escape',
      trusted: true,
      source: 'WebContents.sendInputEvent',
    })
    assert.equal(await ui('document.activeElement?.tagName'), hostFocusBefore)
    await until(
      () =>
        hintUiCalls.some(
          (call) =>
            call.name === 'browser.hints-clear' &&
            call.params.request === queued.request &&
            call.params.nonce === queued.nonce &&
            call.params.attachment === queued.attachment,
        ),
      'native host Escape clears exact delayed activation',
    )
    await wait(350)
    assert.equal(await pageOverlayCount(), 0, 'host Escape left page labels')
    assert.equal(await hostHintCount(), 0, 'host Escape left host labels')
    hintMark('native-host-escape-cancels-selected-delayed-browser-action')
  } finally {
    hintActivationGate = undefined
    releaseHostEscape()
  }
  await wait(300)
  assert.equal(
    (await pageEval<any[]>('window.qaHintEvents')).length,
    clicksBeforeHostEscape,
    'host Escape allowed delayed activation to click',
  )

  await requestPageHints()
  await until(async () => (await pageLabelsFor(page)).length > 0, 'opacity invalidation hints')
  await pageEval(`document.querySelector('#trusted-button').style.opacity='0'`)
  await until(
    async () => (await pageLabelsFor(page)).length === 0 && (await hostHintCount()) === 0,
    'opacity mutation revokes snapshot',
  )
  await requestPageHints()
  await until(async () => (await pageLabelsFor(page)).length > 0, 'transparent target rediscovery')
  assert(
    !(await pageLabelsFor(page)).some((item: any) => /Submit/.test(item.label)),
    'newly transparent target still discoverable',
  )
  await pageNativePress('Escape')
  await pageEval(`document.querySelector('#trusted-button').style.opacity=''`)
  hintMark('transparent-targets-and-ancestors-excluded-and-opacity-mutation-revokes')

  await pageEval(`document.body.tabIndex=-1;document.body.focus()`)
  await captureFrame(page)
  await pageEval(`(() => {
    window.qaCancelKeyUps=[]
    const listener=event=>{if(event.isTrusted)window.qaCancelKeyUps.push(event.key)}
    window.addEventListener('keyup',listener,true)
  })()`)
  const hintsEventsBefore = sent.filter(
    (event) => event.remote === 'A' && event.name === 'hints',
  ).length
  await page.executeJavaScriptInIsolatedWorld(1017, [
    { code: `globalThis.qaSavedHintPoll=__holiPage.hints.poll;__holiPage.hints.poll=()=>[];true` },
  ])
  try {
    const before = await pageEval<number>('window.qaCancelKeyUps.length')
    for (const key of ['f', 'Escape']) {
      const keyCode = key.length === 1 ? key.toLowerCase() : key
      page.sendInputEvent({ type: 'keyDown', keyCode })
      if (key.length === 1) page.sendInputEvent({ type: 'char', keyCode: key })
      page.sendInputEvent({ type: 'keyUp', keyCode })
    }
    await until(
      async () => (await pageEval<number>('window.qaCancelKeyUps.length')) >= before + 2,
      'trusted native f and Escape',
    )
  } finally {
    await page.executeJavaScriptInIsolatedWorld(1017, [
      { code: `__holiPage.hints.poll=qaSavedHintPoll;delete globalThis.qaSavedHintPoll` },
    ])
  }
  await until(() => {
    const freshEvents = sent
      .filter((event) => event.remote === 'A' && event.name === 'hints')
      .slice(hintsEventsBefore)
    const request = freshEvents.find((event) => (event.payload as any).type === 'request')
      ?.payload as any
    return (
      request !== undefined &&
      freshEvents.some((event) => {
        const cancel = event.payload as any
        return (
          cancel.type === 'cancel' &&
          cancel.tab === request.tab &&
          cancel.nonce === request.nonce &&
          cancel.attachment === request.attachment &&
          cancel.request === request.request &&
          cancel.origin === request.origin
        )
      })
    )
  }, 'production emits exact native request cancellation')
  const requestEvent = sent
    .slice()
    .filter((event) => event.remote === 'A' && event.name === 'hints')
    .slice(hintsEventsBefore)
    .find((event) => (event.payload as any).type === 'request')
  const cancelEvent = sent
    .slice()
    .filter((event) => event.remote === 'A' && event.name === 'hints')
    .slice(hintsEventsBefore)
    .find((event) => (event.payload as any).type === 'cancel')
  assert(requestEvent && cancelEvent, 'native request and cancel were not emitted by production')
  assert.deepEqual(cancelEvent.payload, { ...requestEvent.payload, type: 'cancel' })
  await until(
    () =>
      hintUiCalls.some((call) => {
        const cancel = cancelEvent.payload as any
        return (
          call.name === 'browser.hints-clear' &&
          call.params.tab === cancel.tab &&
          call.params.nonce === cancel.nonce &&
          call.params.attachment === cancel.attachment &&
          call.params.request === cancel.request
        )
      }),
    'exact pre-discovery request is cleared by coordinator',
  )
  const cancelledWire = hintUiCalls.find((call) => {
    const cancel = cancelEvent.payload as any
    return (
      call.name === 'browser.hints-clear' &&
      call.params.tab === cancel.tab &&
      call.params.nonce === cancel.nonce &&
      call.params.attachment === cancel.attachment &&
      call.params.request === cancel.request
    )
  })!.params
  assert.deepEqual(
    {
      tab: cancelledWire.tab,
      nonce: cancelledWire.nonce,
      attachment: cancelledWire.attachment,
      request: cancelledWire.request,
    },
    {
      tab: (cancelEvent.payload as any).tab,
      nonce: (cancelEvent.payload as any).nonce,
      attachment: (cancelEvent.payload as any).attachment,
      request: (cancelEvent.payload as any).request,
    },
    'native cancellation clear must match its exact emitted request scope',
  )
  await wait(350)
  assert.equal(await pageOverlayCount(), 0, 'pre-discovery Escape left page labels')
  assert.equal(await hostHintCount(), 0, 'cancelled discovery fell back to host toolbar labels')
  hintMark('native-prediscovery-escape-cancels-request-without-host-fallback')

  await pageEval(
    `document.body.tabIndex=-1;document.body.focus();window.qaReleasedKeys=[];window.addEventListener('keydown',event=>{if(event.isTrusted)qaReleasedKeys.push({key:event.key,prevented:event.defaultPrevented})})`,
  )
  await captureFrame(page)
  await page.executeJavaScriptInIsolatedWorld(1017, [
    { code: `globalThis.qaSavedHintPoll=__holiPage.hints.poll;__holiPage.hints.poll=()=>[];true` },
  ])
  try {
    await pageNativePress('f')
    for (let index = 0; index < 35; index++) await pageNativePress('a')
    await pageNativePress('Escape')
    await pageNativePress('x')
    const pendingEvents = await page.executeJavaScriptInIsolatedWorld(1017, [
      { code: `qaSavedHintPoll()` },
    ])
    assert.equal(pendingEvents.length, 1, 'overflow retained old request or queued keys')
    assert.equal(pendingEvents[0].type, 'revoke')
    assert(Number.isSafeInteger(pendingEvents[0].capture))
    const released = await pageEval<any[]>('window.qaReleasedKeys')
    assert(
      released.some((event) => event.key === 'Escape' && !event.prevented),
      'overflow stuck intercepting Escape',
    )
    assert(
      released.some((event) => event.key === 'x' && !event.prevented),
      'overflow stuck intercepting ordinary body input',
    )
  } finally {
    await page.executeJavaScriptInIsolatedWorld(1017, [
      { code: `__holiPage.hints.poll=qaSavedHintPoll;delete globalThis.qaSavedHintPoll` },
    ])
  }
  await requestPageHints()
  await until(async () => (await pageLabelsFor(page)).length > 0, 'fresh capture after overflow')
  await pageNativePress('Escape')
  hintMark('native-prediscovery-overflow-releases-escape-input-and-fresh-capture')

  await pageEval(`document.body.tabIndex=-1;document.body.focus()`)
  await captureFrame(page)
  assert.equal(await pageOverlayCount(), 0, 'delayed handoff must start before discovery')
  const delayedPollStart = sent.filter(
    (event) => event.remote === 'A' && event.name === 'hints',
  ).length
  const delayedDiscoverStart = hintUiCalls.filter(
    (call) => call.name === 'browser.hints-discover',
  ).length
  const delayedPresentStart = hintUiCalls.filter(
    (call) => call.name === 'browser.hints-present',
  ).length
  await pageEval(`(() => {
    window.qaDelayedKeyUps=[]
    window.addEventListener('keyup',event=>{if(event.isTrusted)window.qaDelayedKeyUps.push(event.key)},true)
  })()`)
  await page.executeJavaScriptInIsolatedWorld(1017, [
    {
      code: `globalThis.qaSavedHintPoll=__holiPage.hints.poll;globalThis.qaDelayedRaw=[];globalThis.qaReleaseRequests=false;globalThis.qaReleaseKeys=false;__holiPage.hints.poll=()=>{qaDelayedRaw.push(...qaSavedHintPoll());const allowed=qaDelayedRaw.filter(event=>(qaReleaseRequests&&event.type==='request')||(qaReleaseKeys&&event.type!=='request'));for(const event of allowed)qaDelayedRaw.splice(qaDelayedRaw.indexOf(event),1);return allowed};true`,
    },
  ])
  try {
    await pageNativePress('f')
    await pageNativePress('a')
    await until(
      async () => (await pageEval<string[]>('window.qaDelayedKeyUps')).includes('a'),
      'trusted native prefix key acknowledgement',
    )
    const rawBeforeOwner = async () =>
      page.executeJavaScriptInIsolatedWorld(1017, [
        {
          code: `qaDelayedRaw.map(event=>({type:event.type,key:event.key,capture:event.capture,owner:!!event.owner}))`,
        },
      ])
    await until(
      async () =>
        (await rawBeforeOwner()).some((event: any) => event.type === 'key' && event.key === 'a'),
      'isolated poll captures native prefix key',
    )
    const capturedPrefix = (await rawBeforeOwner()).find(
      (event: any) => event.type === 'key' && event.key === 'a',
    )
    assert(
      Number.isSafeInteger(capturedPrefix.capture) && !capturedPrefix.owner,
      'fixture did not capture an ownerless native prefix before discovery',
    )
    await page.executeJavaScriptInIsolatedWorld(1017, [
      { code: `globalThis.qaReleaseRequests=true;true` },
    ])
    await until(
      async () => (await pageLabelsFor(page)).length > 0,
      'discovery while prefix remains delayed',
    )
    const discover = hintUiCalls
      .filter((call) => call.name === 'browser.hints-discover')
      .slice(delayedDiscoverStart)
      .at(-1)
    assert(discover, 'production discovery did not reach the browser capability')
    const discoverScope = discover.params
    const eventsForRequest = () =>
      sent
        .filter((event) => event.remote === 'A' && event.name === 'hints')
        .slice(delayedPollStart)
        .map((event) => event.payload as any)
    const requestEvent = eventsForRequest().find((event) => event.type === 'request')
    assert(requestEvent, 'production did not emit native capture request')
    const scopeIdentity = (owner: any) => ({
      tab: owner.tab,
      nonce: owner.nonce,
      attachment: owner.attachment,
      request: owner.request,
      origin: owner.origin,
    })
    const ownerIdentity = (owner: any) => ({
      ...scopeIdentity(owner),
      snapshot: owner.snapshot,
      geometry: owner.geometry,
    })
    assert.deepEqual(
      {
        tab: discoverScope.tab,
        nonce: discoverScope.nonce,
        attachment: discoverScope.attachment,
        request: discoverScope.request,
      },
      {
        tab: requestEvent.tab,
        nonce: requestEvent.nonce,
        attachment: requestEvent.attachment,
        request: requestEvent.request,
      },
      'discovery must retain native request identity',
    )
    const presentation = hintUiCalls
      .filter((call) => call.name === 'browser.hints-present')
      .slice(delayedPresentStart)
      .at(-1)
    assert(presentation, 'production did not present its discovered snapshot')
    const discoverOwner = presentation.params.owner
    assert.equal(
      discoverOwner.origin,
      requestEvent.origin,
      'discovered snapshot lost native request origin',
    )
    const labelsBeforePrefix = await pageLabelsFor(page)
    await page.executeJavaScriptInIsolatedWorld(1017, [
      { code: `globalThis.qaReleaseKeys=true;true` },
    ])
    await until(
      () => eventsForRequest().some((event) => event.type === 'key' && event.key === 'a'),
      'production forwards buffered prefix key to discovered owner',
    )
    const latePrefix = eventsForRequest().find((event) => event.type === 'key' && event.key === 'a')
    assert(latePrefix, 'late capture prefix key was lost')
    assert.deepEqual(
      ownerIdentity(latePrefix),
      ownerIdentity(discoverOwner),
      'late prefix must retain exact discovered owner',
    )
    const expectedPrefixKeys = labelsBeforePrefix
      .filter((label: any) => label.key.startsWith('a'))
      .map((label: any) => label.key)
      .sort()
    assert(
      expectedPrefixKeys.length > 0 && expectedPrefixKeys.length < labelsBeforePrefix.length,
      'prefix must select a nonempty strict subset',
    )
    await until(
      async () =>
        JSON.stringify((await pageLabelsFor(page)).map((label: any) => label.key).sort()) ===
          JSON.stringify(expectedPrefixKeys) &&
        hintUiCalls.some(
          (call) =>
            call.name === 'browser.hints-present' &&
            call.params.p.revision > presentation.params.p.revision &&
            JSON.stringify(ownerIdentity(call.params.owner)) ===
              JSON.stringify(ownerIdentity(discoverOwner)) &&
            JSON.stringify(call.params.p.labels.map((label: any) => label.key).sort()) ===
              JSON.stringify(expectedPrefixKeys),
        ),
      'late prefix successfully presents the exact nonempty subset at a higher revision',
    )
    assert.equal(
      eventsForRequest().filter((event) => event.type === 'key' && event.key === 'a').length,
      1,
      'buffered native prefix was emitted more than once',
    )
    const remainingRaw = await page.executeJavaScriptInIsolatedWorld(1017, [
      { code: `qaDelayedRaw.map(event=>event.type+':'+(event.key||''))` },
    ])
    assert(!remainingRaw.includes('key:a'), 'delayed wrapper retained an already forwarded key')
    const beforeEscapeEvents = eventsForRequest().length
    await page.executeJavaScriptInIsolatedWorld(1017, [{ code: 'qaReleaseKeys=false;true' }])
    await pageNativePress('Escape')
    await until(
      async () => (await pageLabelsFor(page)).length === 0,
      'Escape immediately clears page labels',
    )
    const sourceClear = await ui(
      `holi.trpc(${JSON.stringify({ path: 'cap.run', input: { remote: 'A', name: 'browser.hints-clear', paramsJson: JSON.stringify(discoverScope) } })})`,
    )
    assert.equal(sourceClear.ok, true, 'source cleanup must use the UI-only capability')
    await page.executeJavaScriptInIsolatedWorld(1017, [{ code: 'qaReleaseKeys=true;true' }])
    await until(
      () =>
        eventsForRequest()
          .slice(beforeEscapeEvents)
          .some((event) => event.type === 'cancel' || event.type === 'revoke'),
      'production emits delayed-handoff cancellation after Escape and source cleanup',
    )
    const lateCancel = eventsForRequest()
      .slice(beforeEscapeEvents)
      .find((event) => event.type === 'cancel' || event.type === 'revoke')
    assert(lateCancel, 'Escape cancellation or revoke was lost')
    assert.deepEqual(
      scopeIdentity(lateCancel),
      scopeIdentity(discoverOwner),
      'native cancellation or revoke must retain exact discovered request identity',
    )
    if (lateCancel.type === 'revoke')
      assert.deepEqual(
        ownerIdentity(lateCancel),
        ownerIdentity(discoverOwner),
        'owner revocation must retain exact snapshot and geometry',
      )
    assert.equal(
      eventsForRequest()
        .slice(beforeEscapeEvents)
        .filter((event) => event.type === 'cancel' || event.type === 'revoke').length,
      1,
      'owner cancellation must be emitted once',
    )
    await until(
      async () => (await hostHintCount()) === 0,
      'host labels clear after delayed cancellation',
    )
    hintMark('native-delayed-poll-forwards-prefix-and-escape-through-discovered-owner')
  } finally {
    await page.executeJavaScriptInIsolatedWorld(1017, [
      {
        code: `__holiPage.hints.poll=qaSavedHintPoll;delete globalThis.qaSavedHintPoll;delete globalThis.qaDelayedRaw;delete globalThis.qaReleaseRequests;delete globalThis.qaReleaseKeys`,
      },
    ])
  }
  await pageEval(`document.querySelector('#search').focus()`)
  await requestPageHints('#search')
  await until(async () => (await pageLabelsFor(page)).length > 0, 'field hints')
  const fieldLabels = await pageLabelsFor(page)
  const search = fieldLabels.find((item: any) => /Search/.test(item.label))
  assert(search, 'supported search field missing from hints')
  await pressLabel(search.key)
  await wait(400)
  assert.equal(await pageEval<string>('document.activeElement.id'), 'search')
  await pageNativePress('H')
  assert.equal(await pageEval<string>(`document.querySelector('#search').value`), 'H')
  hintMark('supported-field-handoff-enters-insert-and-receives-native-typing')

  await requestPageHints()
  await until(async () => (await pageLabelsFor(page)).length > 2, 'multi-target hint labels')
  const beforePrefix = await pageLabelsFor(page)
  const firstKey = beforePrefix[0].key[0]
  await pageNativePress(firstKey)
  await wait(100)
  const narrowed = await pageLabelsFor(page)
  assert(narrowed.length <= beforePrefix.length, 'prefix did not narrow page labels')
  await pageNativePress('Backspace')
  await pageNativePress('Escape')
  await wait(250)
  await until(
    async () => (await pageLabelsFor(page)).length === 0 && (await hostHintCount()) === 0,
    'page and host labels revoke after Escape',
  )
  hintMark('native-prefix-backspace-and-escape-clear-request-scoped-labels')

  await requestPageHints()
  await until(async () => (await pageLabelsFor(page)).length > 0, 'overlay invalidation session')
  await ui('qa.setOverlay(true)')
  await until(async () => win.contentView.children.length === 0, 'hint overlay detaches page view')
  await wait(200)
  assert.equal((await pageLabelsFor(page)).length, 0, 'overlay left stale page labels')
  assert.equal(await hostHintCount(), 0, 'overlay left stale shell labels')
  await ui('qa.setOverlay(false)')
  await until(async () => win.contentView.children.length === 1, 'page returns after overlay')
  await pageEval(`document.querySelector('#search').focus()`)
  await pageNativePress('Escape')
  await pageEval(`document.body.tabIndex=-1;document.body.focus()`)
  hintMark('overlay-change-invalidates-page-and-host-labels')

  await requestPageHints()
  await until(async () => (await pageLabelsFor(page)).length > 0, 'hide invalidation session')
  await ui('qa.setVisible(false)')
  await until(async () => win.contentView.children.length === 0, 'hide removes browser view')
  await wait(200)
  assert.equal((await pageLabelsFor(page)).length, 0, 'hide left stale page labels')
  assert.equal(await hostHintCount(), 0, 'hide left stale shell labels')
  await ui('qa.setVisible(true)')
  await until(async () => win.contentView.children.length === 1, 'browser view returns after hide')
  await pageEval(`document.querySelector('#search').focus()`)
  await pageNativePress('Escape')
  await pageEval(`document.body.tabIndex=-1;document.body.focus()`)
  hintMark('hide-return-invalidates-old-page-and-host-labels')

  await invoke('A', 'open', { tab: 'same', url: `${url}/a?hint-replacement` })
  await until(
    () => page.getURL().endsWith('/a?hint-replacement'),
    'hint-owned navigation replacement',
  )
  await wait(350)
  await requestPageHints()
  await until(async () => (await pageLabelsFor(page)).length > 0, 'replacement document hints')
  await pageNativePress('Escape')
  await until(async () => (await pageLabelsFor(page)).length === 0, 'replacement hint cancellation')
  hintMark('hint-owned-navigation-replacement-rearms-current-document')

  await requestPageHints()
  await until(async () => (await pageLabelsFor(page)).length > 0, 'mutation invalidation session')
  await pageEval(
    `document.querySelector('#trusted-button').setAttribute('aria-label','Mutated target')`,
  )
  await until(
    async () => (await pageLabelsFor(page)).length === 0,
    'page mutation invalidates labels',
  )
  await until(async () => (await hostHintCount()) === 0, 'host labels revoke after page mutation')
  hintMark('page-dom-mutation-invalidates-visible-labels-and-actions')

  await requestPageHints()
  await until(async () => (await pageLabelsFor(page)).length > 0, 'scroll invalidation session')
  await pageEval(`document.body.tabIndex=-1;document.body.focus()`)
  await pageNativePress('PageDown')
  await until(
    async () => (await pageLabelsFor(page)).length === 0,
    'page scroll invalidates labels',
  )
  await until(async () => (await hostHintCount()) === 0, 'host labels revoke after page scroll')
  hintMark('native-page-scroll-invalidates-page-and-host-labels')
  await pageEval(`window.scrollTo(0, 0)`)
  await wait(200)

  await requestPageHints()
  await until(async () => (await pageLabelsFor(page)).length > 0, 'shell zoom invalidation session')
  win.webContents.setZoomFactor(1.1)
  await until(
    async () => (await pageLabelsFor(page)).length === 0,
    'shell zoom invalidates page labels',
  )
  await until(async () => (await hostHintCount()) === 0, 'host labels revoke after shell zoom')
  win.webContents.setZoomFactor(1)
  await wait(250)
  hintMark('shell-zoom-invalidates-page-and-host-labels')

  await ui('qa.setVim(false)')
  await wait(300)
  await requestPageHints()
  await wait(250)
  assert.equal((await pageLabelsFor(page)).length, 0, 'preference off exposed page hints')
  assert.equal(await hostHintCount(), 0, 'preference off exposed host hints')
  assert.equal(await pageEval<boolean>('document.activeElement === document.body'), true)
  await ui('qa.setVim(true)')
  await wait(350)
  await pageEval(
    `document.querySelector('#search').value='';document.querySelector('#search').focus()`,
  )
  await pageNativePress('f')
  await wait(250)
  assert.equal((await pageLabelsFor(page)).length, 0, 'insert-mode f opened hints')
  await pageNativePress('f', { meta: true })
  await wait(250)
  assert.equal((await pageLabelsFor(page)).length, 0, 'modified native shortcut opened hints')
  hintMark('preference-off-insert-and-modified-keys-pass-through')

  await pageEval(
    `window.qaHintEvents=[];document.querySelector('#trusted-link').addEventListener('click',e=>qaHintEvents.push({type:'link',trusted:e.isTrusted}))`,
  )
  await requestPageHints()
  await until(async () => (await pageLabelsFor(page)).length > 0, 'link hints')
  const link = (await pageLabelsFor(page)).find((item: any) => /Trusted link/.test(item.label))
  assert(link, 'link target was not discoverable')
  await pressLabel(link.key)
  await until(
    async () => (await pageEval<any[]>('window.qaHintEvents')).length > 0,
    'trusted link click',
  )
  const linkEvents = await pageEval<any[]>('window.qaHintEvents')
  assert.equal(linkEvents.at(-1).trusted, true, 'link action must be trusted')
  hintMark('page-label-activation-produces-trusted-native-link-click')

  const themeEvidence: any[] = []
  const setActualTheme = async (theme: 'light' | 'dark') => {
    for (const wc of [page, win.webContents]) {
      const attachedHere = !wc.debugger.isAttached()
      if (attachedHere) wc.debugger.attach('1.3')
      try {
        await wc.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [] })
      } finally {
        if (attachedHere) wc.debugger.detach()
      }
    }
    await ui(
      `document.documentElement.dataset.theme=${JSON.stringify(theme)};document.documentElement.style.colorScheme=${JSON.stringify(theme)}`,
    )
    await pageEval(`document.documentElement.style.colorScheme=${JSON.stringify(theme)}`)
    await captureFrame(page)
    await captureFrame(win.webContents)
    const host = await ui(
      `({theme:document.documentElement.dataset.theme,scheme:getComputedStyle(document.documentElement).colorScheme,bg:getComputedStyle(document.body).backgroundColor})`,
    )
    const guest = await pageEval<any>(
      `({scheme:getComputedStyle(document.documentElement).colorScheme,bg:getComputedStyle(document.body).backgroundColor})`,
    )
    assert.equal(host.theme, theme)
    assert.equal(host.scheme, theme)
    assert.equal(guest.scheme, theme)
    assert.equal(
      guest.bg,
      theme === 'light' ? 'rgb(255, 255, 255)' : 'rgb(18, 18, 18)',
      'Canvas did not resolve to actual requested scheme',
    )
    return { theme, host, guest }
  }
  const assertInstalledPresentation = async () => {
    const host = await ui(
      `(() => {const s=getComputedStyle(document.querySelector('[data-host-hint-presentation]'));return Object.fromEntries(['backgroundColor','color','fontFamily','fontSize','fontWeight','lineHeight','height','minWidth','paddingInline','paddingBlock','borderRadius','letterSpacing','pointerEvents'].map(name=>[name,s[name]]))})()`,
    )
    const labels = await pageLabelsFor(page)
    assert(labels.length > 0)
    for (const label of labels)
      assert.deepEqual(label.presentation, host, 'isolated page label differs from installed Kbd')
    return host
  }
  for (const theme of ['light', 'dark'] as const) {
    const actual = await setActualTheme(theme)
    await requestPageHints()
    await until(
      async () => (await pageLabelsFor(page)).length > 0,
      `${theme} page screenshot labels`,
    )
    const presentation = await assertInstalledPresentation()
    themeEvidence.push({ ...actual, presentation })
    const image = await page.capturePage()
    assert(!image.isEmpty())
    writeFileSync(join(evidence, `hints-page-${theme}.png`), image.toPNG())
    const shell = await win.capturePage()
    assert(!shell.isEmpty())
    writeFileSync(join(evidence, `hints-shell-${theme}.png`), shell.toPNG())
    await pageNativePress('Escape')
  }
  assert.notEqual(
    themeEvidence[0].presentation.backgroundColor,
    themeEvidence[1].presentation.backgroundColor,
  )
  assert.notEqual(themeEvidence[0].host.bg, themeEvidence[1].host.bg)
  await ui(
    `document.documentElement.style.setProperty('--muted','rgb(211, 223, 231)');document.documentElement.style.setProperty('--muted-foreground','rgb(31, 47, 59)')`,
  )
  await requestPageHints()
  await until(async () => (await pageLabelsFor(page)).length > 0, 'custom semantic labels')
  const custom = await assertInstalledPresentation()
  assert.equal(custom.backgroundColor, 'rgb(211, 223, 231)')
  assert.equal(custom.color, 'rgb(31, 47, 59)')
  themeEvidence.push({ theme: 'custom', presentation: custom })
  await pageNativePress('Escape')
  await ui(
    `document.documentElement.style.removeProperty('--muted');document.documentElement.style.removeProperty('--muted-foreground')`,
  )
  hintMark('native-page-light-dark-and-shell-evidence-captured')
  hintMark('installed-kbd-light-dark-and-custom-theme-presentation-matches-page')

  if (process.env.HOLI_758_CHILD_HINTS === '1') {
    const frameOperationLedger: any[] = []
    const pendingFrameOperations = new Set<any>()
    let omittedFrameOperations = 0
    const recordFrameOperation = (
      method: string,
      metadata: Record<string, unknown>,
      invoke: () => any,
    ) => {
      if (pendingFrameOperations.size >= 512) {
        omittedFrameOperations += 1
        return invoke()
      }
      const event: any = { method, ...metadata, enteredAt: performance.now(), outcome: 'pending' }
      frameOperationLedger.push(event)
      if (frameOperationLedger.length > 512) frameOperationLedger.shift()
      pendingFrameOperations.add(event)
      try {
        return Promise.resolve(invoke()).then(
          (result) => {
            event.outcome = 'fulfilled'
            event.settledAt = performance.now()
            pendingFrameOperations.delete(event)
            return result
          },
          (error) => {
            event.outcome = 'rejected'
            event.error = String(error).slice(0, 300)
            event.settledAt = performance.now()
            pendingFrameOperations.delete(event)
            throw error
          },
        )
      } catch (error) {
        event.outcome = 'rejected'
        event.error = String(error).slice(0, 300)
        event.settledAt = performance.now()
        pendingFrameOperations.delete(event)
        throw error
      }
    }
    const operationStage = (expression: string) => {
      if (/globalThis\.__holiPage\s*=/.test(expression)) return 'bootstrap'
      const calls: [RegExp, string][] = [
        [/^__holiPage\.hints\.discover\(/, 'hints-discover'],
        [/^__holiPage\.hints\.currentCapture\(/, 'hints-current-capture'],
        [/^__holiPage\.hints\.enableChild\(/, 'hints-enable-child'],
        [/^__holiPage\.hints\.present\(/, 'hints-present'],
        [/^__holiPage\.hints\.poll\(/, 'hints-poll'],
        [/^__holiPage\.hints\.clear\(/, 'hints-clear'],
        [/^__holiPage\.vim\.configure\(/, 'vim-configure'],
      ]
      return calls.find(([pattern]) => pattern.test(expression))?.[1]
    }
    const nativeFrameSendCommand = page.debugger.sendCommand.bind(page.debugger)
    page.debugger.sendCommand = ((method: string, ...args: any[]) => {
      const params = args[0]
      let stage: string | undefined
      if (method === 'Runtime.callFunctionOn') {
        const declaration = params?.functionDeclaration
        if (
          typeof declaration === 'string' &&
          /^function measureFrameOwner\(input\)/.test(declaration)
        ) {
          const operation = params?.arguments?.[0]?.value?.observation?.operation
          stage =
            operation === 'observe' || operation === 'release'
              ? `frame-observation-${operation}`
              : 'measureFrameOwner'
        }
      } else {
        const expression = params?.expression
        if (typeof expression === 'string') stage = operationStage(expression)
      }
      return recordFrameOperation(
        method,
        {
          stage,
          sessionId: args[1] ?? null,
          frameId: params?.frameId ?? null,
          executionContextId: params?.executionContextId ?? null,
          contextId: params?.contextId ?? null,
          uniqueContextId: params?.uniqueContextId ?? null,
        },
        () => nativeFrameSendCommand(method, ...args),
      )
    }) as typeof page.debugger.sendCommand
    const originalIsolatedWorld = page.executeJavaScriptInIsolatedWorld.bind(page)
    page.executeJavaScriptInIsolatedWorld = ((...args: any[]) => {
      const source = args[1]?.map((item: any) => item.code ?? '').join(' ') ?? ''
      return recordFrameOperation(
        'executeJavaScriptInIsolatedWorld',
        { stage: operationStage(source) ?? 'page-evaluation', worldId: args[0] },
        () => originalIsolatedWorld(...args),
      )
    }) as typeof page.executeJavaScriptInIsolatedWorld
    const previousNonce = (
      sent.findLast((event) => event.remote === 'A' && event.name === 'vim-mode')?.payload as
        { nonce?: string } | undefined
    )?.nonce
    await invoke('A', 'open', { tab: 'same', url: `${url}/758-root` })
    await until(() => {
      const state = sent.findLast((event) => event.remote === 'A' && event.name === 'vim-mode')
        ?.payload as { nonce?: string; mode?: string } | undefined
      return !!state?.nonce && state.nonce !== previousNonce
    }, 'direct-child document Vim readiness')
    await until(() => page.getURL().endsWith('/758-root'), 'direct-child root navigation')
    const direct = () => page.mainFrame.frames.filter((frame) => frame.url.includes('/758-'))
    await until(() => direct().length === 4, 'four direct child documents')
    await until(
      async () =>
        (
          await Promise.all(
            direct().map((frame) => frame.executeJavaScript('!!document.querySelector("#action")')),
          )
        ).every(Boolean),
      'direct-child buttons ready',
    )
    const sameFrames = direct().filter((frame) => frame.url.endsWith('/758-same'))
    const same = sameFrames[0]!
    const samePeer = sameFrames[1]!
    await Promise.all(
      sameFrames.map((frame, index) =>
        frame.executeJavaScript(
          `document.querySelector('#action').setAttribute('aria-label','Same-origin sibling ${index}')`,
        ),
      ),
    )
    let crossA = direct().find((frame) => frame.url.endsWith('/758-cross-a'))!
    const crossB = direct().find((frame) => frame.url.endsWith('/758-cross-b'))!
    assert.notEqual(same, samePeer)
    assert.notEqual(same, crossA)
    assert.notEqual(crossA, crossB)
    assert.notEqual(
      crossA.processId,
      page.mainFrame.processId,
      'cross-origin fixture did not become an OOPIF',
    )
    const wrappedNativeFrames = new Set<any>()
    const instrumentNativeFrameProbes = () => {
      const frames = new Set([page.mainFrame, ...page.mainFrame.framesInSubtree])
      for (const frame of frames) {
        if (wrappedNativeFrames.has(frame)) continue
        wrappedNativeFrames.add(frame)
        const original = frame.executeJavaScript
        frame.executeJavaScript = function (...args: any[]) {
          const code = args[0]
          const isOwnedProbe =
            typeof code === 'string' &&
            /^debugger;\s*\/\/# sourceURL=holi-frame-probe:\/\//.test(code)
          if (!isOwnedProbe) return original.apply(this, args)
          return recordFrameOperation(
            'WebFrameMain.executeJavaScript',
            {
              stage: 'native-frame-probe',
              processId: frame.processId,
              routingId: frame.routingId,
            },
            () => original.apply(this, args),
          )
        }
      }
    }
    const labelsForChildren = async (previous: any) => {
      await until(() => {
        const snapshot = hintSnapshots.at(-1)
        return (
          snapshot !== previous &&
          hintPresentations.some(
            (item) =>
              item.result === true &&
              item.params.owner.request === snapshot.owner.request &&
              item.params.owner.nonce === snapshot.owner.nonce &&
              item.params.owner.tab === snapshot.owner.tab &&
              item.params.owner.attachment === snapshot.owner.attachment &&
              item.params.owner.origin === snapshot.owner.origin &&
              item.params.owner.snapshot === snapshot.owner.snapshot &&
              item.params.owner.geometry === snapshot.owner.geometry,
          )
        )
      }, 'shared direct-child labels presented').catch((error) => {
        try {
          writeFileSync(
            join(evidence, 'direct-child-hints-failure.json'),
            JSON.stringify(
              {
                source: process.env.HOLI_553_SHA,
                sourceHash: process.env.HOLI_553_SOURCE_HASH,
                capturedAt: new Date().toISOString(),
                operationLedger: hintOperationSnapshot(),
                frameOperationLedger: {
                  events: frameOperationLedger,
                  pending: [...pendingFrameOperations],
                  omittedOperations: omittedFrameOperations,
                },
                error: String(error),
                previousSnapshot: previous,
                snapshots: hintSnapshots.slice(-4),
                presentations: hintPresentations.slice(-12),
                calls: hintUiCalls.slice(-24),
                failures: hintUiFailures.slice(-12),
                events: sent.filter((event) => event.remote === 'A').slice(-24),
                runtimeErrors,
                checks: hintsChecks,
              },
              null,
              2,
            ),
          )
        } catch (diagnosticError) {
          console.error('Could not save direct-child hint diagnostics', diagnosticError)
        }
        throw error
      })
      const snapshot = hintSnapshots.at(-1)
      const shown = hintPresentations
        .filter(
          (item) =>
            item.result === true &&
            item.params.owner.request === snapshot.owner.request &&
            item.params.owner.nonce === snapshot.owner.nonce &&
            item.params.owner.tab === snapshot.owner.tab &&
            item.params.owner.attachment === snapshot.owner.attachment &&
            item.params.owner.origin === snapshot.owner.origin &&
            item.params.owner.snapshot === snapshot.owner.snapshot &&
            item.params.owner.geometry === snapshot.owner.geometry,
        )
        .at(-1)!
      return snapshot.targets
        .map((target: any) => ({
          ...target,
          key: shown.params.p.labels.find((label: any) => label.id === target.id)?.key,
        }))
        .filter((target: any) => target.key)
    }
    const requestDirect = async () => {
      const previous = hintSnapshots.at(-1)
      await requestPageHints()
      return labelsForChildren(previous)
    }
    instrumentNativeFrameProbes()
    let labels = await requestDirect()
    writeFileSync(
      join(evidence, 'direct-child-hints-first-discovery.json'),
      JSON.stringify(
        {
          source: process.env.HOLI_553_SHA,
          sourceHash: process.env.HOLI_553_SOURCE_HASH,
          capturedAt: new Date().toISOString(),
          operationLedger: hintOperationSnapshot(),
          frameOperationLedger: {
            events: frameOperationLedger,
            pending: [...pendingFrameOperations],
            omittedOperations: omittedFrameOperations,
          },
        },
        null,
        2,
      ),
    )
    assert(
      ['Same-origin sibling 0', 'Same-origin sibling 1', 'Child cross-a', 'Child cross-b'].every(
        (name) => labels.some((target: any) => target.label === name),
      ),
    )
    assert.equal(new Set(labels.map((target: any) => target.key)).size, labels.length)
    for (const [name, frame] of [
      ['same', same],
      ['same-peer', samePeer],
      ['cross-a', crossA],
      ['cross-b', crossB],
    ] as const) {
      const chosen = labels.find(
        (target: any) =>
          target.label ===
          (name.startsWith('same')
            ? `Same-origin sibling ${name === 'same' ? 0 : 1}`
            : `Child ${name}`),
      )!
      const before = await Promise.all(
        [same, samePeer, crossA, crossB].map((frame) =>
          frame.executeJavaScript('qaClicks.filter(event=>event.id==="action").length'),
        ),
      )
      await pressLabel(chosen.key)
      await until(
        async () =>
          (await frame.executeJavaScript('qaClicks.filter(event=>event.id==="action").length')) >
          before[['same', 'same-peer', 'cross-a', 'cross-b'].indexOf(name)],
        `trusted child ${name} click`,
      )
      const after = await Promise.all(
        [same, samePeer, crossA, crossB].map((frame) =>
          frame.executeJavaScript('qaClicks.filter(event=>event.id==="action")'),
        ),
      )
      for (const [index, events] of after.entries()) {
        assert.equal(
          events.length,
          before[index] +
            (index === ['same', 'same-peer', 'cross-a', 'cross-b'].indexOf(name) ? 1 : 0),
        )
        assert(events.every((event: any) => event.trusted))
      }
      hintMark(`direct-child-${name}-trusted-input-and-sibling-isolation`)
      labels = await requestDirect()
    }
    await until(
      () =>
        same.frames.some((frame) => frame.url.endsWith('/758-nested-same')) &&
        samePeer.frames.some((frame) => frame.url.endsWith('/758-nested-same')),
      'nested same-origin descendants under both same-origin parent frames',
    )
    const nestedSame = same.frames.find((frame) => frame.url.endsWith('/758-nested-same'))!
    const nestedSamePeer = samePeer.frames.find((frame) => frame.url.endsWith('/758-nested-same'))!
    assert.notEqual(nestedSame, nestedSamePeer)
    assert.equal(nestedSame.parent, same, 'nested frame must belong to the intended parent object')
    assert.equal(
      nestedSame.processId,
      same.processId,
      'same-origin nested frame must share process',
    )
    assert.equal(nestedSame.url, nestedSamePeer.url)
    assert.equal(nestedSame.origin, same.origin)
    assert(nestedSame.frames.length === 0, 'fixture must contain a real nested ancestry level')
    await Promise.all([
      same.executeJavaScript(
        `document.querySelector('#action').setAttribute('aria-label','Nested case parent')`,
      ),
      samePeer.executeJavaScript(
        `document.querySelector('#action').setAttribute('aria-label','Nested case peer parent')`,
      ),
      nestedSame.executeJavaScript(
        `document.querySelector('#action').setAttribute('aria-label','Nested case target')`,
      ),
      nestedSamePeer.executeJavaScript(
        `document.querySelector('#action').setAttribute('aria-label','Nested case peer')`,
      ),
    ])
    labels = await requestDirect()
    const nestedSameTarget = labels.find((target: any) => target.label === 'Nested case target')
    assert(nestedSameTarget, 'nested same-origin action must appear in shared labels')
    const nestedDocuments = [same, samePeer, nestedSame, nestedSamePeer]
    const nestedBefore = await Promise.all(
      nestedDocuments.map((frame) => frame.executeJavaScript('qaClicks.length')),
    )
    await pressLabel(nestedSameTarget.key)
    await until(
      async () => (await nestedSame.executeJavaScript('qaClicks.length')) === nestedBefore[2] + 1,
      'nested same-origin trusted target activation',
    )
    assert.equal(await nestedSame.executeJavaScript('qaClicks.at(-1).trusted'), true)
    assert.deepEqual(
      await Promise.all(nestedDocuments.map((frame) => frame.executeJavaScript('qaClicks.length'))),
      [nestedBefore[0], nestedBefore[1], nestedBefore[2] + 1, nestedBefore[3]],
      'nested activation must not affect its parent or same-URL peer documents',
    )
    hintMark('nested-same-origin-frame-trusted-activation-and-document-isolation')
    labels = await requestDirect()
    const geometryStyle = async (value: string) => {
      await pageEval(
        `(() => { const f=[...document.querySelectorAll('iframe')].find(x=>x.src.endsWith('/758-cross-a')); f.style.cssText=${JSON.stringify(value)} })()`,
      )
    }
    try {
      for (const [name, style] of [
        [
          'content-box-scaled',
          'box-sizing:content-box;border:9px solid red;padding:11px;transform-origin:0 0;transform:translate(23px,17px) scale(1.2,1.35)',
        ],
        [
          'border-box-scaled',
          'box-sizing:border-box;border:3px solid red;padding:5px;transform-origin:0 0;transform:translate(19px,13px) scale(1.15,1.3)',
        ],
      ] as const) {
        await geometryStyle(style)
        labels = await requestDirect()
        const selected = labels.find((target: any) => target.label === 'Child cross-a')
        assert(selected, `${name} target missing from fresh snapshot`)
        const before = await Promise.all(
          [same, samePeer, crossA, crossB].map((frame) =>
            frame.executeJavaScript('qaClicks.filter(event=>event.id==="action").length'),
          ),
        )
        await pressLabel(selected.key)
        await until(
          async () =>
            (await crossA.executeJavaScript(
              'qaClicks.filter(event=>event.id==="action").length',
            )) ===
            before[2] + 1,
          `${name} trusted click`,
        )
        assert.equal(
          await crossA.executeJavaScript(
            'qaClicks.filter(event=>event.id==="action").at(-1).trusted',
          ),
          true,
          `${name} target click must be trusted`,
        )
        assert.deepEqual(
          await Promise.all(
            [same, samePeer, crossA, crossB].map((frame) =>
              frame.executeJavaScript('qaClicks.filter(event=>event.id==="action").length'),
            ),
          ),
          [before[0], before[1], before[2] + 1, before[3]],
        )
        hintMark(`child-frame-${name}-trusted-target-and-peer-isolation`)
      }
    } finally {
      await geometryStyle('')
    }
    const assertRecovered = async (name: string) => {
      labels = await requestDirect()
      const target = labels.find((item: any) => item.label === 'Child cross-a')
      assert(target, `${name} recovery needs a fresh target`)
      const before = await Promise.all(
        [same, samePeer, crossA, crossB].map((frame) =>
          frame.executeJavaScript('qaClicks.filter(event=>event.id==="action").length'),
        ),
      )
      await pressLabel(target.key)
      await until(
        async () =>
          (await crossA.executeJavaScript('qaClicks.filter(event=>event.id==="action").length')) ===
          before[2] + 1,
        `${name} recovery trusted click`,
      )
      assert.equal(
        await crossA.executeJavaScript(
          'qaClicks.filter(event=>event.id==="action").at(-1).trusted',
        ),
        true,
      )
      assert.deepEqual(
        await Promise.all(
          [same, samePeer, crossA, crossB].map((frame) =>
            frame.executeJavaScript('qaClicks.filter(event=>event.id==="action").length'),
          ),
        ),
        [before[0], before[1], before[2] + 1, before[3]],
      )
      hintMark(`child-frame-${name}-recovery-trusted-click-peer-isolation`)
    }
    try {
      await pageEval(
        `(() => {const f=[...document.querySelectorAll('iframe')].find(x=>x.src.endsWith('/758-cross-a'));const p=f.parentElement;p.dataset.qaClip='1';p.style.cssText='height:1px;overflow:hidden'})()`,
      )
      labels = await requestDirect()
      assert(
        !labels.some((target: any) => target.label === 'Child cross-a'),
        'clipped child target must be absent',
      )
      hintMark('child-frame-ancestor-overflow-clipping-target-absent')
    } finally {
      await pageEval(
        `(() => {const p=document.querySelector('[data-qa-clip]');if(p){p.style.cssText='';delete p.dataset.qaClip}})()`,
      )
    }
    await assertRecovered('ancestor-overflow-clipping')
    try {
      await pageEval(
        `(() => {const f=[...document.querySelectorAll('iframe')].find(x=>x.src.endsWith('/758-cross-a'));const r=f.getBoundingClientRect();const o=document.createElement('div');o.dataset.qaOcclusion='1';o.style.cssText='position:fixed;z-index:2147483647;pointer-events:auto;left:'+r.left+'px;top:'+r.top+'px;width:'+r.width+'px;height:'+r.height+'px';document.body.append(o)})()`,
      )
      labels = await requestDirect()
      assert(
        !labels.some((target: any) => target.label === 'Child cross-a'),
        'occluded child target must be absent',
      )
      hintMark('child-frame-page-overlay-occlusion-target-absent')
    } finally {
      await pageEval(`document.querySelector('[data-qa-occlusion]')?.remove()`)
    }
    await assertRecovered('page-overlay-occlusion')
    try {
      await geometryStyle('transform-origin:0 0;transform:rotate(12deg) skewX(8deg)')
      labels = await requestDirect()
      assert(
        !labels.some((target: any) => target.label === 'Child cross-a'),
        'unsupported transform target must be absent',
      )
      hintMark('child-frame-unsupported-iframe-transform-target-absent')
    } finally {
      await geometryStyle('')
    }
    await assertRecovered('unsupported-iframe-transform')
    const nested = crossA.frames.find((frame) => frame.url.endsWith('/758-nested'))
    assert(nested, 'cross-origin child did not create its nested frame')
    await until(
      async () => !!(await nested.executeJavaScript('document.querySelector("#action")')),
      'nested child action ready',
    )
    assert.notEqual(
      nested.processId,
      crossA.processId,
      'nested cross-origin fixture did not create a distinct renderer process',
    )
    const nestedClicksBefore = await nested.executeJavaScript('qaClicks.length')
    const siblingClicksBefore = await Promise.all(
      [same, crossA, crossB].map((frame) => frame.executeJavaScript('qaClicks.length')),
    )
    labels = await requestDirect()
    const nestedTarget = labels.find((target: any) => target.label === 'Child nested')
    assert(nestedTarget, 'nested OOPIF target was not discovered')
    await pressLabel(nestedTarget.key)
    await until(
      async () => (await nested.executeJavaScript('qaClicks.length')) === nestedClicksBefore + 1,
      'trusted nested OOPIF activation',
    )
    assert.equal(
      await nested.executeJavaScript('qaClicks.at(-1).trusted'),
      true,
      'nested OOPIF activation must be trusted native input',
    )
    assert.deepEqual(
      await Promise.all(
        [same, crossA, crossB].map((frame) => frame.executeJavaScript('qaClicks.length')),
      ),
      siblingClicksBefore,
    )
    hintMark('nested-oopif-target-uses-trusted-input-in-intended-document')
    await until(
      async () => (await hostHintCount()) === 0,
      'nested activation retires shared labels',
    )
    const childPress = async (key: string) => {
      const before = await crossA.executeJavaScript('qaChildKeys.length')
      const printable = key.length === 1
      const vk = printable ? key.toUpperCase().charCodeAt(0) : key === 'Backspace' ? 8 : 27
      await page.debugger.sendCommand('Input.dispatchKeyEvent', {
        type: printable ? 'keyDown' : 'rawKeyDown',
        key,
        code: printable ? `Key${key.toUpperCase()}` : key,
        windowsVirtualKeyCode: vk,
        ...(printable ? { text: key, unmodifiedText: key } : {}),
      })
      await page.debugger.sendCommand('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key,
        code: printable ? `Key${key.toUpperCase()}` : key,
        windowsVirtualKeyCode: vk,
      })
      await until(
        async () => (await crossA.executeJavaScript('qaChildKeys.length')) > before,
        `trusted OOPIF ${key}`,
      )
    }
    page.focus()
    await crossA.executeJavaScript('document.body.tabIndex=-1;document.body.focus()')
    await until(
      () =>
        page.focusedFrame === crossA &&
        reportFrames.get(
          sent.findLast((event) => event.remote === 'A' && event.name === 'vim-mode')!,
        ) === crossA,
      'OOPIF input mode readiness',
    )
    const previousChildRequest = hintSnapshots.at(-1)
    await childPress('f')
    labels = await labelsForChildren(previousChildRequest)
    await childPress('Backspace')
    await childPress('Escape')
    await until(async () => (await hostHintCount()) === 0, 'child Escape retires shared labels')
    hintMark('direct-oopif-origin-f-backspace-escape')
    let releaseDiscovery!: () => void
    let discoveryEntered!: () => void
    let discoverySettled!: (outcome: { ok: boolean; value?: unknown }) => void
    const enteredDiscovery = new Promise<void>((resolve) => (discoveryEntered = resolve))
    const settledDiscovery = new Promise<{ ok: boolean; value?: unknown }>(
      (resolve) => (discoverySettled = resolve),
    )
    hintDiscoveryGate = {
      wait: new Promise<void>((resolve) => (releaseDiscovery = resolve)),
      entered: discoveryEntered,
      settled: discoverySettled,
    }
    await crossA.executeJavaScript(
      "window.qaOrdinaryKeys=[];document.addEventListener('keydown',e=>qaOrdinaryKeys.push({key:e.key,trusted:e.isTrusted}),true)",
    )
    try {
      await childPress('f')
      await enteredDiscovery
      const scope = hintUiCalls.findLast((call) => call.name === 'browser.hints-discover')!.params
      const clear = await ui(
        'holi.trpc(' +
          JSON.stringify({
            path: 'cap.run',
            input: { remote: 'A', name: 'browser.hints-clear', paramsJson: JSON.stringify(scope) },
          }) +
          ')',
      )
      assert.equal(clear.ok, true)
      releaseDiscovery()
      const stale = await settledDiscovery
      assert.equal(stale.ok, true)
      assert.equal(stale.value, null, 'cancelled discovery must not produce targets')
      await until(
        async () => (await hostHintCount()) === 0,
        'cancelled child discovery has no host labels',
      )
      await childPress('x')
      assert(
        await crossA.executeJavaScript("qaOrdinaryKeys.some(e=>e.key==='x' && e.trusted)"),
        'cancelled ownerless child capture must release ordinary native keys',
      )
    } finally {
      hintDiscoveryGate = undefined
      releaseDiscovery()
    }
    page.focus()
    await crossA.executeJavaScript('document.body.focus()')
    const recoveredRequest = hintSnapshots.at(-1)
    await childPress('f')
    labels = await labelsForChildren(recoveredRequest)
    const recoveredTarget = labels.find((target: any) => target.label === 'Child cross-a')!
    assert(recoveredTarget)
    const recoveredClicks = await crossA.executeJavaScript('qaClicks.length')
    for (const key of recoveredTarget.key) await childPress(key)
    await until(
      async () => (await crossA.executeJavaScript('qaClicks.length')) === recoveredClicks + 1,
      'fresh child capture activates after early cancellation',
    )
    assert.equal(await crossA.executeJavaScript('qaClicks.at(-1).trusted'), true)
    hintMark('direct-child-prediscovery-clear-releases-native-input-and-fresh-capture')
    for (const theme of ['light', 'dark'] as const) {
      await setActualTheme(theme)
      labels = await requestDirect()
      assert(labels.some((target: any) => target.label === 'Child cross-a'))
      await crossA.executeJavaScript(
        'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
      )
      const painted = await page.capturePage()
      assert(!painted.isEmpty())
      const image = await page.capturePage()
      assert(!image.isEmpty())
      writeFileSync(join(evidence, `child-hints-${theme}.png`), image.toPNG())
      await pageNativePress('Escape')
    }
    const delayedOwnershipCases = [
      {
        name: 'layout-translation',
        invalidate: async () => {
          await geometryStyle('transform:translate(31px,19px)')
          await until(async () => (await hostHintCount()) === 0, 'translated child retires hints')
          await geometryStyle('')
        },
      },
      {
        name: 'page-zoom',
        invalidate: async () => {
          const viewport = await pageEval<{ width: number; dpr: number }>(
            '({width:innerWidth,dpr:devicePixelRatio})',
          )
          const ratiosAt = async (expected: number) =>
            (
              await Promise.all(
                page.mainFrame.framesInSubtree.map((frame) =>
                  frame.executeJavaScript('devicePixelRatio'),
                ),
              )
            ).every((ratio) => Math.abs(ratio - expected) < 0.000001)
          page.setZoomFactor(1.25)
          await until(
            async () =>
              (await pageEval<number>('innerWidth')) < viewport.width &&
              (await ratiosAt(viewport.dpr * 1.25)),
            'zoom applied to page and child documents',
          )
          await until(async () => (await hostHintCount()) === 0, 'zoom retires child hints')
          page.setZoomFactor(1)
          await until(
            async () =>
              (await pageEval<number>('innerWidth')) === viewport.width &&
              (await ratiosAt(viewport.dpr)),
            'restored zoom applied to page and child documents',
          )
        },
      },
      {
        name: 'hide-return',
        invalidate: async () => {
          await ui('qa.setVisible(false)')
          await until(() => win.contentView.children.length === 0, 'child view hidden')
          await ui('qa.setVisible(true)')
          await until(() => win.contentView.children.length === 1, 'child view returned')
        },
      },
      {
        name: 'displayed-a-b-a',
        invalidate: async () => {
          host.setDisplayed('B')
          await ui('qa.setRemote("B")')
          host.setDisplayed('A')
          await ui('qa.setRemote("A")')
          await until(() => win.contentView.children.length === 1, 'child view after A-B-A')
        },
      },
      {
        name: 'child-navigation',
        invalidate: async () => {
          const previousDocument = await crossA.executeJavaScript('qaDocument')
          await pageEval(
            `(() => {const old=[...document.querySelectorAll('iframe')].find(f=>f.src.endsWith('/758-cross-a'));old.replaceWith(old.cloneNode(true))})()`,
          )
          await until(async () => {
            const fresh = direct().find((frame) => frame.url.endsWith('/758-cross-a'))
            if (!fresh || fresh === crossA) return false
            const document = await fresh
              .executeJavaScript('window.qaDocument')
              .catch(() => undefined)
            if (!document || document === previousDocument) return false
            crossA = fresh
            return true
          }, 'replacement child document identity')
        },
      },
    ] as const
    for (const scenario of delayedOwnershipCases) {
      labels = await requestDirect()
      const selected = labels.find((target: any) => target.label === 'Child cross-a')!
      let release!: () => void
      let entered!: () => void
      const gateEntered = new Promise<void>((resolve) => (entered = resolve))
      let settle!: (outcome: { ok: boolean; value?: unknown }) => void
      const settled = new Promise<{ ok: boolean; value?: unknown }>((resolve) => {
        settle = resolve
      })
      hintActivationGate = {
        wait: new Promise<void>((resolve) => (release = resolve)),
        entered,
        settled: settle,
      }
      let countsBefore = await Promise.all(
        [same, samePeer, crossA, crossB].map((frame) =>
          frame.executeJavaScript('qaClicks.filter(event=>event.id===\"action\").length'),
        ),
      )
      try {
        const activation = pressLabel(selected.key)
        await gateEntered
        await scenario.invalidate()
        if (scenario.name === 'child-navigation')
          countsBefore = [countsBefore[0], countsBefore[1], 0, countsBefore[3]]
        release()
        await activation
        const outcome = await settled
        assert(
          !outcome.ok || outcome.value === false,
          `${scenario.name} must refuse the retired activation`,
        )
      } finally {
        hintActivationGate = undefined
        release()
      }
      await until(async () => (await hostHintCount()) === 0, `${scenario.name} retires labels`)
      assert.deepEqual(
        await Promise.all(
          [same, samePeer, crossA, crossB].map((frame) =>
            frame.executeJavaScript('qaClicks.filter(event=>event.id===\"action\").length'),
          ),
        ),
        countsBefore,
        `${scenario.name} must not activate a retired child or sibling`,
      )
      hintMark(`direct-child-delayed-${scenario.name}-activation-retired`)
      if (scenario.name === 'child-navigation') {
        await until(
          async () => !!(await crossA.executeJavaScript('document.querySelector("#action")')),
          'replacement child action ready',
        )
      }
      await assertRecovered(scenario.name)
    }

    labels = await requestDirect()
    const delayed = labels.find((target: any) => target.label === 'Child cross-a')!
    let release!: () => void
    let entered!: () => void
    const pending = new Promise<void>((resolve) => {
      entered = resolve
    })
    hintActivationGate = {
      wait: new Promise<void>((resolve) => {
        release = resolve
      }),
      entered,
    }
    const before = await crossA.executeJavaScript('qaClicks.length')
    let delayedActivation: any
    try {
      await pressLabel(delayed.key)
      await pending
      delayedActivation = hintUiCalls
        .filter((call) => call.name === 'browser.hints-activate')
        .at(-1)?.params
      assert(delayedActivation, 'selected child activation did not reach the capability')
      await pageNativePress('Escape')
      await until(async () => (await hostHintCount()) === 0, 'delayed child cancellation')
      await until(
        () =>
          hintOperations.some(
            (operation) =>
              operation.name === 'browser.hints-clear' &&
              operation.scope.tab === delayedActivation.owner.tab &&
              operation.scope.nonce === delayedActivation.owner.nonce &&
              operation.scope.attachment === delayedActivation.owner.attachment &&
              operation.scope.request === delayedActivation.owner.request &&
              operation.settledAt !== undefined,
          ),
        'this child request cancellation clear acknowledged before releasing activation',
      )
    } finally {
      hintActivationGate = undefined
      release()
    }
    await until(
      () =>
        hintOperations.some(
          (operation) =>
            operation.name === 'browser.hints-activate' &&
            operation.scope.tab === delayedActivation?.owner.tab &&
            operation.scope.nonce === delayedActivation?.owner.nonce &&
            operation.scope.attachment === delayedActivation?.owner.attachment &&
            operation.scope.request === delayedActivation?.owner.request &&
            operation.settledAt !== undefined,
        ),
      'cancelled child activation settled',
    )
    assert.equal(await crossA.executeJavaScript('qaClicks.length'), before)
    hintMark('direct-child-delayed-selection-cancelled-before-native-input')

    const childClicks = () =>
      crossA.executeJavaScript('qaClicks.filter(event=>event.id==="action")')
    async function clickChild() {
      labels = await requestDirect()
      const chosen = labels.find((target: any) => target.label === 'Child cross-a')!
      const before = (await childClicks()).length
      await pressLabel(chosen.key)
      await until(async () => (await childClicks()).length === before + 1, 'fresh child click')
      const events = await childClicks()
      assert(events.at(-1).trusted, 'subsequent child activation must remain native')
    }
    const debuggerClient = page.debugger
    const originalSendCommand = debuggerClient.sendCommand.bind(debuggerClient)
    const exercisePendingPress = async (failure: 'cancel' | 'reject') => {
      labels = await requestDirect()
      const chosen = labels.find((target: any) => target.label === 'Child cross-a')!
      const before = (await childClicks()).length
      let release!: () => void
      let entered!: () => void
      const pressEntered = new Promise<void>((resolve) => {
        entered = resolve
      })
      let released!: () => void
      const drainAcknowledged = new Promise<void>((resolve) => {
        released = resolve
      })
      debuggerClient.sendCommand = async (method, params, sessionId) => {
        const result = await originalSendCommand(method, params, sessionId)
        if (method === 'Input.dispatchMouseEvent' && (params as any)?.type === 'mousePressed') {
          entered()
          if (failure === 'cancel') await new Promise<void>((resolve) => (release = resolve))
          else throw new Error('fixture rejected delivered press acknowledgement')
        }
        if (method === 'Input.dispatchMouseEvent' && (params as any)?.type === 'mouseReleased')
          released()
        return result
      }
      try {
        await pressLabel(chosen.key)
        await pressEntered
        if (failure === 'cancel') {
          const activation = hintUiCalls
            .filter((call) => call.name === 'browser.hints-activate')
            .at(-1)!
          const owner = activation.params.owner
          const cleared = await ui(
            `holi.trpc(${JSON.stringify({ path: 'cap.run', input: { remote: 'A', name: 'browser.hints-clear', paramsJson: JSON.stringify({ tab: owner.tab, nonce: owner.nonce, attachment: owner.attachment, request: owner.request }) } })})`,
          )
          assert.equal(cleared.ok, true, 'exact selected child request must clear')
          await until(async () => (await hostHintCount()) === 0, 'child cancellation clears labels')
          release()
        }
        await drainAcknowledged
        assert.equal(
          (await childClicks()).length,
          before,
          `delivered child press ${failure} does not activate retired target`,
        )
      } finally {
        release?.()
        debuggerClient.sendCommand = originalSendCommand
      }
      await clickChild()
      assert.equal((await childClicks()).length, before + 1)
    }
    await exercisePendingPress('cancel')
    hintMark('direct-child-cancel-after-delivered-press-drains-without-activation')
    await exercisePendingPress('reject')
    hintMark('direct-child-rejected-press-ack-drains-and-next-click-works')
  }

  await stopHintRecording()
  assert(hintFrame > 0, 'hint interaction recording has no native page frames')
  writeFileSync(
    join(evidence, 'hints-result.json'),
    JSON.stringify(
      {
        ok: true,
        checks: hintsChecks,
        source: process.env.HOLI_553_SHA,
        sourceHash: process.env.HOLI_553_SOURCE_HASH,
        runtimeErrors,
        trustedButton: buttonEvents.at(-1),
        trustedLink: linkEvents.at(-1),
        pageTargets: pageLabels.map((item: any) => item.label),
        hostTargets: hostLabels.map((item: any) => item.label),
        evidence: [
          'hints-page-light.png',
          'hints-page-dark.png',
          'hints-shell-light.png',
          'hints-shell-dark.png',
          ...(process.env.HOLI_758_CHILD_HINTS === '1'
            ? ['child-hints-light.png', 'child-hints-dark.png']
            : []),
        ],
        interactionFrames: hintFrame,
        captureWarnings,
        themeEvidence,
      },
      null,
      2,
    ),
  )
  await setActualTheme('light')
  await invoke('A', 'open', { tab: 'same', url: `${url}/a` })
  await until(() => page.getURL().endsWith('/a'), 'toolbar starting document restored')
  await captureFrame(page)
  await badge('insert')
}

async function pageLabelsFor(target: WebContentsView['webContents']): Promise<any[]> {
  return target.executeJavaScriptInIsolatedWorld(1017, [{ code: `__holiPage.hints.inspect()` }])
}
async function pageOverlayCount(): Promise<number> {
  return (await pageLabelsFor(view.webContents)).length
}
