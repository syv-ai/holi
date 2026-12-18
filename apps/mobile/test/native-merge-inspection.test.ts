import { afterEach, expect, it, vi } from 'vitest'
import { inspectNativeWorkingCopyMerge } from '../app/native-integration.ios'

class FoundationArray {
  constructor(readonly values: unknown[] = []) {}
  get count() {
    return this.values.length
  }
  objectAtIndex(index: number) {
    return this.values[index]
  }
}

class FoundationDictionary {
  constructor(readonly values: Record<string, unknown>) {}
  get allKeys() {
    return new FoundationArray(Object.keys(this.values))
  }
  objectForKey(key: string) {
    return this.values[key]
  }
}

class FoundationNumber {
  constructor(readonly value: number) {}
  valueOf() {
    return this.value
  }
  get boolValue() {
    return this.value !== 0
  }
}

class FoundationString {
  constructor(readonly value: string) {}
  toString() {
    return this.value
  }
}

class ErrorReference {
  value?: unknown
}

const nullValue = {}

vi.stubGlobal('NSArray', FoundationArray)
vi.stubGlobal('NSDictionary', FoundationDictionary)
vi.stubGlobal('NSNumber', FoundationNumber)
vi.stubGlobal('NSString', FoundationString)
vi.stubGlobal('NSNull', { null: () => nullValue })
vi.stubGlobal('interop', { Reference: ErrorReference })

afterEach(() => vi.unstubAllGlobals())

function inspect(flag: unknown) {
  const client = {
    retainedMergeStatusError: () =>
      new FoundationDictionary({
        merge: new FoundationDictionary({ acknowledged: flag, present: flag }),
      }),
  }
  return inspectNativeWorkingCopyMerge(client as never, '/vault') as {
    acknowledged: unknown
    present: unknown
  }
}

it('preserves boolean flags and rejects numeric values outside Foundation booleans', () => {
  expect(inspect(true)).toEqual({ acknowledged: true, present: true })
  expect(inspect(false)).toEqual({ acknowledged: false, present: false })
  expect(inspect(0)).toEqual({ acknowledged: false, present: false })
  expect(inspect(1)).toEqual({ acknowledged: true, present: true })
  expect(inspect(new FoundationNumber(0))).toEqual({ acknowledged: false, present: false })
  expect(inspect(new FoundationNumber(1))).toEqual({ acknowledged: true, present: true })

  for (const value of [2, 0.5, Number.NaN]) {
    expect(() => inspect(new FoundationNumber(value))).toThrow()
    expect(() => inspect(value)).toThrow()
  }
})
