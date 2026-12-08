import React, { useState } from 'react'
import { label } from './counter-label.js?copy=one'
import { urlAlphabet } from 'https://esm.run/nanoid@5.1.5/url-alphabet/index.js'

export function Counter() {
  const [count, setCount] = useState(0)
  return (
    <button
      id="counter"
      type="button"
      aria-label="External counter"
      onClick={() => setCount((value) => value + 1)}
    >
      {label} {count} {urlAlphabet.slice(0, 5)}
    </button>
  )
}
