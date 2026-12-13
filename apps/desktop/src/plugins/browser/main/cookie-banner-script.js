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

  function matches(selector) {
    try {
      return document.querySelector(selector)
    } catch {
      return null
    }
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
      if (previous.visibility)
        element.style.setProperty('visibility', previous.visibility, previous.priority)
      else element.style.removeProperty('visibility')
    }
    owned.clear()
  }

  function detected(rule) {
    return rule.detectCmp.every((step) => {
      const selector = step.exists || step.visible
      const element = matches(selector)
      const result = step.exists ? Boolean(element) : visible(element)
      return step.negated ? !result : result
    })
  }

  function contextMatches(context) {
    if (!context) return true
    if (context.main === true && window.top !== window) return false
    if (context.frame === false && window.top !== window) return false
    if (context.urlPattern && !new RegExp(context.urlPattern).test(location.href)) return false
    return true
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
          const target = matches(prehide)
          if (
            !target ||
            target === document.documentElement ||
            target === document.body ||
            target.matches('main, article') ||
            target.querySelector('main, article')
          )
            continue
          const bannerSelector = selector
          if (bannerSelector && target.contains(matches(bannerSelector))) continue
          setHidden(target)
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
