import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import {
  piScrollMarkers,
  paintedPiScrollMarkers,
  validatePiTranscriptScrollMatrix,
  validatePiTranscriptScrollReceipt,
} from './pi-link-hints-native-smoke-scroll.mjs'

const receipt = () => {
  const visibleRows = 37
  const replyBytes = Buffer.from(piScrollMarkers.join('\n'))
  const pageUpBytes = Buffer.from(piScrollMarkers.slice(0, visibleRows).join('\n'))
  const pageDownBytes = Buffer.from(piScrollMarkers.slice(-visibleRows).join('\n'))
  const owner = { terminalId: 'terminal-a', sessionId: 'session-a', provider: 'pi' }
  const presentation = { caller: 'surface', theme: 'dark', account: 'fixture', vault: 'fixture/pi' }
  const geometry = { terminal: [0, 0, 900, 600], screen: [0, 40, 900, 540], input: [0, 0, 0, 0] }
  const native = { pid: 1234, start: 'owned-process-start' }
  return {
    visibleRows,
    markers: {
      initial: piScrollMarkers.slice(-visibleRows),
      pageUp: piScrollMarkers.slice(0, visibleRows),
      pageDown: piScrollMarkers.slice(-visibleRows),
    },
    input: [
      {
        id: owner.terminalId,
        data: '\x1b[5~',
        writeIndex: 8,
        trusted: true,
        target: 'terminal',
        terminalId: owner.terminalId,
      },
      {
        id: owner.terminalId,
        data: '\x1b[6~',
        writeIndex: 9,
        trusted: true,
        target: 'terminal',
        terminalId: owner.terminalId,
      },
    ],
    writeStart: 8,
    keyEvents: [
      {
        key: 'PageUp',
        type: 'keydown',
        trusted: true,
        target: 'terminal',
        terminalId: owner.terminalId,
      },
      {
        key: 'PageUp',
        type: 'keyup',
        trusted: true,
        target: 'terminal',
        terminalId: owner.terminalId,
      },
      {
        key: 'PageDown',
        type: 'keydown',
        trusted: true,
        target: 'terminal',
        terminalId: owner.terminalId,
      },
      {
        key: 'PageDown',
        type: 'keyup',
        trusted: true,
        target: 'terminal',
        terminalId: owner.terminalId,
      },
    ],
    owner,
    ownerAfter: { ...owner },
    presentation,
    presentationAfter: { ...presentation },
    geometry,
    geometryAfter: structuredClone(geometry),
    elementIdentity: true,
    screenIdentity: true,
    inputIdentity: true,
    lifecycleStable: true,
    native,
    nativeAfter: { ...native },
    requestCount: 2,
    requestCountAfter: 2,
    callbackCount: 1,
    hintInput: [],
    retainedTarget: {
      currentBeforeScroll: true,
      currentAfterScroll: false,
      refusedBefore: true,
      currentWhileAway: false,
      refusedWhileAway: true,
      currentOnReturn: false,
      refusedOnReturn: true,
      currentAfterDiscovery: false,
      refusedAfter: true,
    },
    freshTargetActivated: true,
    freshTargetActivations: 1,
    scrollOutput: {
      reply: {
        bytes: replyBytes,
        start: 500,
        end: 500 + replyBytes.length,
        sha256: createHash('sha256').update(replyBytes).digest('hex'),
      },
      pageUp: {
        bytes: pageUpBytes,
        start: 500 + replyBytes.length,
        end: 500 + replyBytes.length + pageUpBytes.length,
        sha256: createHash('sha256').update(pageUpBytes).digest('hex'),
      },
      pageDown: {
        bytes: pageDownBytes,
        start: 500 + replyBytes.length + pageUpBytes.length,
        end: 500 + replyBytes.length + pageUpBytes.length + pageDownBytes.length,
        sha256: createHash('sha256').update(pageDownBytes).digest('hex'),
      },
    },
  }
}

test('recognizes the native slashed-zero glyph without losing its row number', () => {
  assert.deepEqual(paintedPiScrollMarkers(['SCROLL-ROW-Ø29', 'SCROLL-ROW-030']), [
    'SCROLL-ROW-029',
    'SCROLL-ROW-030',
  ])
  assert.deepEqual(paintedPiScrollMarkers(['SCROLL-ROW-129']), [])
})

test('accepts native numbered transcript scroll and one fresh hint recovery', () => {
  assert.equal(validatePiTranscriptScrollReceipt(receipt()), true)
})

test('accepts a native viewport repaint without requiring unpainted transcript history', () => {
  const value = receipt()
  const bytes = Buffer.from(value.markers.initial.join('\n'))
  value.scrollOutput.reply = {
    ...value.scrollOutput.reply,
    bytes,
    end: value.scrollOutput.reply.start + bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  }
  assert.equal(validatePiTranscriptScrollReceipt(value), true)
})

test('requires the owned native focus mode for preparation reports outside hint input', () => {
  const value = receipt()
  value.focusPreparation = {
    nativePid: value.native.pid,
    outputBase64: Buffer.from('\x1b[?1004h').toString('base64'),
    writeIndex: value.writeStart + value.input.length,
    write: { id: value.owner.terminalId, data: '\x1b[O' },
    sourceFocused: true,
    hostFocused: true,
  }
  assert.equal(validatePiTranscriptScrollReceipt(value), true)
  for (const mutate of [
    (focus) => {
      focus.outputBase64 = Buffer.from('\x1b[?1004h\x1b[?1004l').toString('base64')
    },
    (focus) => {
      focus.outputBase64 = ''
    },
    (focus) => {
      focus.nativePid++
    },
    (focus) => {
      focus.writeIndex++
    },
    (focus) => {
      focus.write.data = 'f'
    },
    (focus) => {
      focus.sourceFocused = false
    },
  ]) {
    const changed = receipt()
    changed.focusPreparation = structuredClone(value.focusPreparation)
    mutate(changed.focusPreparation)
    assert.throws(() => validatePiTranscriptScrollReceipt(changed))
  }
})

test('requires one scroll receipt for each caller and theme', () => {
  const receipts = ['surface', 'agents'].flatMap((path) =>
    ['light', 'dark'].map((theme) => ({ path, theme, receipt: receipt() })),
  )
  assert.equal(validatePiTranscriptScrollMatrix(receipts), true)
  assert.throws(() => validatePiTranscriptScrollMatrix(receipts.slice(1)))
  assert.throws(() => validatePiTranscriptScrollMatrix([...receipts, receipts[0]]))
})

test('rejects untrusted, changed-owner, non-returning, and uncorrelated scroll evidence', () => {
  for (const mutate of [
    (value) => (value.input[0].trusted = false),
    (value) => (value.keyEvents[3].trusted = false),
    (value) => (value.ownerAfter.terminalId = 'replacement'),
    (value) => (value.markers.pageDown = value.markers.pageUp),
    (value) => (value.scrollOutput.reply.end += 1),
    (value) => (value.scrollOutput.pageUp.bytes[0] = 0),
    (value) => (value.retainedTarget.currentBeforeScroll = false),
    (value) => (value.retainedTarget.refusedWhileAway = false),
    (value) => (value.retainedTarget.currentAfterDiscovery = true),
    (value) => (value.presentationAfter.theme = 'light'),
    (value) => value.geometryAfter.screen[2]++,
    (value) => (value.screenIdentity = false),
    (value) => (value.inputIdentity = false),
    (value) => (value.lifecycleStable = false),
    (value) => value.nativeAfter.pid++,
    (value) => value.requestCountAfter++,
    (value) => value.hintInput.push({ data: '\x1b[2~' }),
    (value) => (value.freshTargetActivations = 2),
  ]) {
    const value = receipt()
    mutate(value)
    assert.throws(() => validatePiTranscriptScrollReceipt(value))
  }
})
