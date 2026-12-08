import assert from 'node:assert/strict'
import { fixtureOrigins } from './mdx-native-fixture-constants.mts'

export function requireOnlyDestinations(current, baseline, allowed, label) {
  const destinations = [...fixtureOrigins, 'unexpected', 'unattributed']
  for (const destination of destinations) {
    assert(current.destinations?.[destination], `${label}: destination observation unavailable`)
    if (!allowed.includes(destination)) {
      assert.deepEqual(
        current.destinations[destination],
        baseline.destinations[destination],
        `${label}: unexpected Node network activity for ${destination}`,
      )
    }
  }
  for (const [field, total] of [
    ['dnsResources', current.dns],
    ['socketResources', current.socket],
    ['httpStarted', current.requests.length],
  ]) {
    assert.equal(
      destinations.reduce((sum, origin) => sum + current.destinations[origin][field], 0),
      total,
      `${label}: ${field} observations do not account for the aggregate`,
    )
  }
}

export function requireTransport(current, baseline, origins) {
  for (const origin of origins) {
    for (const field of [
      'resolve4',
      'resolve6',
      'dnsResources',
      'socketResources',
      'tls',
      'verifiedPeer',
      'httpCreated',
      'httpStarted',
    ]) {
      assert(
        current.destinations[origin]?.[field] > baseline.destinations[origin]?.[field],
        `Actual ${field} observation unavailable for ${origin}`,
      )
    }
    const now = current.destinations[origin]
    const before = baseline.destinations[origin]
    assert.equal(
      now.verifiedPeer - before.verifiedPeer,
      now.tls - before.tls,
      `Not all TLS connections for ${origin} had a verified matching peer`,
    )
  }
}

export function requireRoutes(snapshot, start, allowed) {
  const sent = snapshot.requests.slice(start.requests.length)
  assert(
    sent.every(({ route, get, credentials }) => allowed.includes(route) && get && !credentials),
    'An unapproved route or credential-bearing/non-GET request reached Node HTTPS',
  )
  assert.deepEqual(
    [...new Set(sent.map(({ route }) => route))].sort(),
    [...allowed].sort(),
    'Expected production HTTPS requests were not observed',
  )
}
export function requireResponse(snapshot, route, test) {
  assert(
    snapshot.responses.some((entry) => entry.route === route && test(entry.status)),
    `No expected public HTTPS response for ${route}`,
  )
}
