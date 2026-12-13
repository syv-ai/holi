import rulesText from '@duckduckgo/autoconsent/rules/rules.json?raw'
import script from './cookie-banner-script.js?raw'

const maintainedHosts: Record<string, { hosts: string[]; protocols: string[] }> = {
  gayfute: { hosts: ['gayfute.com', 'www.gayfute.com'], protocols: ['http:', 'https:'] },
  glastonburyfestivals: {
    hosts: ['glastonburyfestivals.co.uk', 'www.glastonburyfestivals.co.uk'],
    protocols: ['https:'],
  },
  imdb: { hosts: ['imdb.com', 'www.imdb.com', 'm.imdb.com'], protocols: ['https:'] },
  'nhs-jobs': { hosts: ['jobs.nhs.uk', 'www.jobs.nhs.uk'], protocols: ['http:', 'https:'] },
  'reddit.com': { hosts: ['www.reddit.com', 'old.reddit.com'], protocols: ['https:'] },
  ryanair: { hosts: ['ryanair.com', 'www.ryanair.com'], protocols: ['https:'] },
  'stoneacre.co.uk': {
    hosts: ['stoneacre.co.uk', 'www.stoneacre.co.uk'],
    protocols: ['http:', 'https:'],
  },
  whatnot: { hosts: ['whatnot.com', 'www.whatnot.com'], protocols: ['http:', 'https:'] },
}

const maintained = JSON.parse(rulesText) as {
  autoconsent: Array<Record<string, unknown> & { name: string }>
}

function supported(rule: Record<string, unknown> & { name: string }) {
  const detection = rule.detectCmp
  const rejection = rule.optOut
  return (
    Array.isArray(detection) &&
    detection.length > 0 &&
    detection.every(
      (step) =>
        typeof step === 'object' &&
        step !== null &&
        Object.keys(step).length === 1 &&
        (typeof step.exists === 'string' || typeof step.visible === 'string'),
    ) &&
    Array.isArray(rejection) &&
    rejection.length === 1 &&
    typeof rejection[0] === 'object' &&
    rejection[0] !== null &&
    Object.keys(rejection[0]).length === 1 &&
    typeof rejection[0].waitForThenClick === 'string'
  )
}

const rules = Object.entries(maintainedHosts).flatMap(([name, context]) => {
  const rule = maintained.autoconsent.find((candidate) => candidate.name === name)
  if (!rule || !supported(rule)) return []
  return [
    {
      ...context,
      rule: {
        detectCmp: rule.detectCmp,
        optOut: rule.optOut,
        prehideSelectors: Array.isArray(rule.prehideSelectors)
          ? rule.prehideSelectors.filter(
              (selector): selector is string => typeof selector === 'string',
            )
          : [],
      },
    },
  ]
})

export const COOKIE_BANNER_SCRIPT = script.replace('__HOLI_COOKIE_RULES__', JSON.stringify(rules))

export default COOKIE_BANNER_SCRIPT
