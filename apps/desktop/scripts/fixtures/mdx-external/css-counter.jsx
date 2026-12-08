import React, { useState } from 'react'
import './execution.css'
import { urlAlphabet } from 'https://esm.run/nanoid@5.1.5/url-alphabet/index.js'

export function Counter() {
  const [count, setCount] = useState(0)
  return (
    <section id="css-card">
      <h1 id="css-glyphs">Styled native MDX</h1>
      <div id="css-image" role="img" aria-label="Selected density candidate" />
      <button
        id="counter"
        type="button"
        aria-label="External counter"
        onClick={(event) => {
          if (event.isTrusted && navigator.userActivation.isActive) setCount((value) => value + 1)
        }}
      >
        External counter {count} {urlAlphabet.slice(0, 5)}
      </button>
    </section>
  )
}
