import rulesText from '@duckduckgo/autoconsent/rules/rules.json?raw'
import script from './cookie-banner-script.js?raw'

const maintained = JSON.parse(rulesText) as {
  autoconsent: Array<Record<string, unknown> & { name: string }>
}

function isSelectorStep(step: unknown): step is Record<string, unknown> {
  return (
    typeof step === 'object' &&
    step !== null &&
    Object.keys(step).every((key) => ['exists', 'visible', 'negated', 'check'].includes(key)) &&
    (typeof (step as Record<string, unknown>).exists === 'string' ||
      typeof (step as Record<string, unknown>).visible === 'string') &&
    Object.values(step).every((value) => typeof value === 'string' || typeof value === 'boolean') &&
    (!(step as Record<string, unknown>).check ||
      ['any', 'all', 'none'].includes(String((step as Record<string, unknown>).check)))
  )
}

function rejectSelector(rule: Record<string, unknown>) {
  if (!Array.isArray(rule.optOut) || rule.optOut.length !== 1) return undefined
  const action = rule.optOut[0]
  if (typeof action !== 'object' || action === null || Object.keys(action).length !== 1)
    return undefined
  const selector = (action as Record<string, unknown>).waitForThenClick
  if (typeof selector !== 'string' || selector.includes(',')) return undefined
  const target = selector.trim().split(/\s+/).at(-1) ?? ''
  if (
    !/(reject|decline|refuse|essential|required|necessary)/i.test(target) ||
    /[()*:]/.test(target)
  )
    return undefined
  return selector
}

const rules = maintained.autoconsent.flatMap((rule) => {
  if (
    !Array.isArray(rule.detectCmp) ||
    !rule.detectCmp.length ||
    !rule.detectCmp.every(isSelectorStep) ||
    !Array.isArray(rule.detectPopup) ||
    !rule.detectPopup.length ||
    !rule.detectPopup.every(isSelectorStep)
  )
    return []
  const positiveIdentity = [...rule.detectCmp, ...rule.detectPopup].some(
    (step) =>
      !step.negated &&
      typeof (step.exists ?? step.visible) === 'string' &&
      /cookie|consent|gdpr|cmp/i.test(String(step.exists ?? step.visible)),
  )
  if (!positiveIdentity) return []
  const popupSelectors = rule.detectPopup
    .filter((step) => !step.negated && typeof step.visible === 'string')
    .map((step) => step.visible as string)
  const prehideSelectors = Array.isArray(rule.prehideSelectors)
    ? rule.prehideSelectors.filter((selector): selector is string => typeof selector === 'string')
    : []
  const selector = rejectSelector(rule)
  return [
    {
      name: rule.name,
      runContext: rule.runContext,
      detectCmp: rule.detectCmp,
      detectPopup: rule.detectPopup,
      popupSelectors,
      selector,
      prehideSelectors,
    },
  ]
})

export const COOKIE_BANNER_SCRIPT = script.replace('__HOLI_COOKIE_RULES__', () =>
  JSON.stringify(rules),
)
