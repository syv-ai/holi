import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

export const piScrollPrompt = 'show the numbered transcript rows'
export const piScrollMarkers = Array.from(
  { length: 72 },
  (_, index) => `SCROLL-ROW-${String(index + 1).padStart(3, '0')}`,
)
export const piScrollReply = `${piScrollMarkers.join('\n')}\nhttps://example.invalid/fixture`

export function paintedPiScrollMarkers(recognized) {
  return recognized.flatMap((line) => {
    const text = line
      .toUpperCase()
      .replace(/Ø/g, '0')
      .replace(/[^A-Z0-9]/g, '')
    return piScrollMarkers.filter((marker) => text.includes(marker.replace(/[^A-Z0-9]/g, '')))
  })
}

const digest = (value) => createHash('sha256').update(value).digest('hex')

export function validatePiTranscriptScrollMatrix(receipts) {
  const expected = ['agents:dark', 'agents:light', 'surface:dark', 'surface:light']
  assert.deepEqual(receipts.map(({ path, theme }) => `${path}:${theme}`).sort(), expected)
  for (const { receipt } of receipts) validatePiTranscriptScrollReceipt(receipt)
  return true
}

export function validatePiTranscriptScrollReceipt(receipt) {
  assert(receipt && typeof receipt === 'object')
  const validWindow = (markers) => {
    const first = piScrollMarkers.indexOf(markers[0])
    return (
      markers.length > 0 &&
      markers.every((marker, index) => piScrollMarkers[first + index] === marker)
    )
  }
  assert(validWindow(receipt.markers.initial))
  assert(validWindow(receipt.markers.pageUp))
  assert.deepEqual(receipt.markers.pageDown, receipt.markers.initial)
  assert(receipt.markers.initial.length > 0 && receipt.markers.pageUp.length > 0)
  assert(
    piScrollMarkers.indexOf(receipt.markers.pageUp[0]) <
      piScrollMarkers.indexOf(receipt.markers.initial[0]),
  )
  assert.deepEqual(
    receipt.input.map(({ data }) => data),
    ['\x1b[5~', '\x1b[6~'],
  )
  assert.equal(receipt.input.length, 2)
  assert.deepEqual(
    receipt.keyEvents.map(({ key, type }) => [key, type]),
    [
      ['PageUp', 'keydown'],
      ['PageUp', 'keyup'],
      ['PageDown', 'keydown'],
      ['PageDown', 'keyup'],
    ],
  )
  assert(
    receipt.keyEvents.every(
      ({ trusted, target, terminalId }) =>
        trusted && target === 'terminal' && terminalId === receipt.owner.terminalId,
    ),
  )
  assert.deepEqual(
    receipt.input.map(({ writeIndex }) => writeIndex),
    [receipt.writeStart, receipt.writeStart + 1],
  )
  assert(
    receipt.input.every(
      ({ trusted, target, terminalId, id }) =>
        trusted &&
        target === 'terminal' &&
        terminalId === receipt.owner.terminalId &&
        id === receipt.owner.terminalId,
    ),
  )
  assert.deepEqual(receipt.ownerAfter, receipt.owner)
  assert.deepEqual(receipt.presentationAfter, receipt.presentation)
  assert.deepEqual(receipt.geometryAfter, receipt.geometry)
  assert.equal(receipt.elementIdentity, true)
  assert.equal(receipt.screenIdentity, true)
  assert.equal(receipt.inputIdentity, true)
  assert.equal(receipt.lifecycleStable, true)
  assert.deepEqual(receipt.nativeAfter, receipt.native)
  assert.equal(receipt.requestCountAfter, receipt.requestCount)
  assert.equal(receipt.callbackCount, 1)
  assert.deepEqual(receipt.hintInput, [])
  if (receipt.focusPreparation) {
    const focus = receipt.focusPreparation
    const output = Buffer.from(focus.outputBase64, 'base64')
    const enabled = output.lastIndexOf(Buffer.from('\x1b[?1004h'))
    assert(enabled >= 0 && enabled > output.lastIndexOf(Buffer.from('\x1b[?1004l')))
    assert.equal(focus.nativePid, receipt.native.pid)
    assert.equal(focus.writeIndex, receipt.writeStart + receipt.input.length)
    assert.deepEqual(focus.write, { id: receipt.owner.terminalId, data: '\x1b[O' })
    assert.equal(focus.sourceFocused, true)
    assert.equal(focus.hostFocused, true)
  }
  assert.deepEqual(receipt.retainedTarget, {
    currentBeforeScroll: true,
    currentAfterScroll: false,
    refusedBefore: true,
    currentWhileAway: false,
    refusedWhileAway: true,
    currentOnReturn: false,
    refusedOnReturn: true,
    currentAfterDiscovery: false,
    refusedAfter: true,
  })
  assert.equal(receipt.freshTargetActivated, true)
  assert.equal(receipt.freshTargetActivations, 1)
  const outputSpan = (span, markers) => {
    assert.equal(span.sha256, digest(span.bytes))
    assert.equal(span.start + span.bytes.length, span.end)
    let cursor = 0
    for (const marker of markers) {
      const found = span.bytes.indexOf(Buffer.from(marker), cursor)
      assert(found >= cursor)
      cursor = found + Buffer.byteLength(marker)
    }
  }
  outputSpan(receipt.scrollOutput.reply, receipt.markers.initial)
  outputSpan(receipt.scrollOutput.pageUp, receipt.markers.pageUp)
  outputSpan(receipt.scrollOutput.pageDown, receipt.markers.pageDown)
  assert(receipt.scrollOutput.pageUp.start >= receipt.scrollOutput.reply.end)
  assert(receipt.scrollOutput.pageDown.start >= receipt.scrollOutput.pageUp.end)
  assert(receipt.scrollOutput.reply.bytes.length > 0)
  assert(receipt.scrollOutput.pageUp.bytes.length > 0)
  assert(receipt.scrollOutput.pageDown.bytes.length > 0)
  return true
}
