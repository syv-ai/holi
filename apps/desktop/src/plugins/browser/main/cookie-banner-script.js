;(function () {
  if (globalThis.__holiCookieBanners) return
  const rules = __HOLI_COOKIE_RULES__
  const owned = new Map()
  const timers = new Set()
  const handled = new WeakSet()
  let disposed = false
  let observer
  let passes = 0
  let scheduled = false

  function elements(selector) {
    try {
      return [...document.querySelectorAll(selector)]
    } catch {
      return []
    }
  }

  function matches(selector) {
    return elements(selector)[0] ?? null
  }

  function visible(element) {
    if (!element || !element.isConnected || !element.getClientRects().length) return false
    const style = getComputedStyle(element)
    return style.visibility !== 'hidden' && style.display !== 'none'
  }

  function setHidden(element) {
    if (
      !element ||
      element === document.documentElement ||
      element === document.body ||
      element.matches('main, article') ||
      element.querySelector('main, article') ||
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
      if (
        element.style.getPropertyValue('visibility') !== 'hidden' ||
        element.style.getPropertyPriority('visibility') !== 'important'
      )
        continue
      if (previous.visibility)
        element.style.setProperty('visibility', previous.visibility, previous.priority)
      else element.style.removeProperty('visibility')
    }
    owned.clear()
  }

  function detected(rule) {
    return [...rule.detectCmp, ...rule.detectPopup].every((step) => {
      const found = elements(step.exists || step.visible)
      const result = step.exists
        ? found.length > 0
        : step.check === 'none'
          ? found.every((element) => !visible(element))
          : step.check === 'all'
            ? found.length > 0 && found.every(visible)
            : found.some(visible)
      return step.negated ? !result : result
    })
  }

  function contextMatches(context) {
    const main = window.top === window
    if (main ? context?.main === false : context?.frame !== true) return false
    try {
      return !context?.urlPattern || new RegExp(context.urlPattern).test(location.href)
    } catch {
      return false
    }
  }

  function schedule(delay) {
    if (disposed || scheduled || passes >= 120) return
    scheduled = true
    const timer = setTimeout(() => {
      timers.delete(timer)
      scheduled = false
      run()
    }, delay)
    timers.add(timer)
  }

  function run() {
    if (disposed || passes >= 120) return
    restore()
    passes += 1
    let relevant = false
    let acted = false
    for (const rule of rules) {
      if (!contextMatches(rule.runContext) || !detected(rule)) continue
      relevant = true
      const selector = rule.selector
      const button = selector && matches(selector)
      if (
        button &&
        visible(button) &&
        !button.matches(':disabled,[aria-disabled="true"]') &&
        !handled.has(button)
      ) {
        handled.add(button)
        restore()
        button.click()
        acted = true
        break
      }
      if (!acted) {
        for (const prehide of rule.prehideSelectors) {
          for (const target of elements(prehide)) setHidden(target)
        }
      }
    }
    if (passes >= 120) {
      observer.disconnect()
      for (const timer of timers) clearTimeout(timer)
      timers.clear()
      return
    }
    if (relevant && !acted) schedule(400)
  }

  observer = new MutationObserver(() => schedule(100))
  observer.observe(document, { childList: true, subtree: true })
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
