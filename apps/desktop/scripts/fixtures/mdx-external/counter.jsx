import React, { useState } from 'react'
import { label } from './counter-label.js?copy=one'
import { nanoid } from 'https://esm.run/nanoid@5.1.5/url-alphabet/index.js'

export function Counter() {
  const [count, setCount] = useState(0)
  return (
    <button
      type="button"
      aria-label="External counter"
      onClick={() => setCount((value) => value + 1)}
    >
      {label} {count} {nanoid(5)}
    </button>
  )
}
