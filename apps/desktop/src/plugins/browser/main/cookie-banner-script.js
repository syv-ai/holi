;(function () {
  const rules = __HOLI_COOKIE_RULES__
  const owned = new Map()
  const timers = new Set()
  let disposed = false
  let running = false
  let observer
  let passes = 0

  function matches(selector) {
    try {
      return document.querySelector(selector)
    } catch {
      return null
    }
  }

  function visible(element) {
    return Boolean(
      element &&
      element.isConnected &&
      element.getClientRects().length &&
      getComputedStyle(element).visibility !== 'hidden' &&
      getComputedStyle(element).display !== 'none',
    )
  }

  function setHidden(element) {
    if (
      !element ||
      element === document.documentElement ||
      element === document.body ||
      owned.has(element)
    )
      return
    owned.set(element, {
      visibility: element.style.getPropertyValue('visibility'),
      priority: element.style.getPropertyPriority('visibility'),
    })
    element.style.setProperty('visibility', 'hidden', 'important')
  }

  function restore() {
    for (const [element, previous] of owned) {
      if (previous.visibility)
        element.style.setProperty('visibility', previous.visibility, previous.priority)
      else element.style.removeProperty('visibility')
    }
    owned.clear()
  }

  function later(fn, delay) {
    if (timers.size) return
    const timer = setTimeout(() => {
      timers.delete(timer)
      if (!disposed) fn()
    }, delay)
    timers.add(timer)
  }

  function safeRule(rule) {
    return (
      rule &&
      Array.isArray(rule.detectCmp) &&
      rule.detectCmp.length &&
      Array.isArray(rule.optOut) &&
      rule.optOut.length === 1 &&
      Object.keys(rule.optOut[0]).length === 1 &&
      typeof rule.optOut[0].waitForThenClick === 'string' &&
      rule.detectCmp.every(
        (step) =>
          Object.keys(step).length === 1 &&
          ['exists', 'visible'].some((key) => typeof step[key] === 'string'),
      )
    )
  }

  function execute(rule) {
    if (disposed || running || !safeRule(rule)) return false
    const detected = rule.detectCmp.every((step) => {
      const selector = step.exists || step.visible
      const element = matches(selector)
      return step.exists ? Boolean(element) : visible(element)
    })
    if (!detected) return false
    const button = matches(rule.optOut[0].waitForThenClick)
    if (!visible(button) || button.matches(':disabled,[aria-disabled="true"]')) return false
    running = true
    button.click()
    running = false
    return true
  }

  function run() {
    if (disposed || running || passes++ > 120) return
    const rule = rules.find(
      (candidate) =>
        candidate.hosts.includes(location.hostname) &&
        candidate.protocols.includes(location.protocol),
    )
    if (
      rule &&
      (!safeRule(rule.rule) || !execute(rule.rule)) &&
      Array.isArray(rule.rule.prehideSelectors)
    ) {
      for (const selector of rule.rule.prehideSelectors) {
        if (
          typeof selector === 'string' &&
          !/(^|\s)(html|body|main|#app|#root)(\s|$)/i.test(selector)
        )
          setHidden(matches(selector))
      }
    }
  }

  observer = new MutationObserver(() => {
    if (!running && !disposed) later(run, 80)
  })
  observer.observe(document, { childList: true, subtree: true, attributes: true })
  run()

  Object.defineProperty(globalThis, '__holiCookieBanners', {
    configurable: true,
    value: {
      dispose() {
        if (disposed) return
        disposed = true
        observer.disconnect()
        for (const timer of timers) clearTimeout(timer)
        timers.clear()
        restore()
        delete globalThis.__holiCookieBanners
      },
    },
  })
})()
