let last = { alt: false, at: 0 }

const WINDOW_MS = 400

function note(event: MouseEvent | KeyboardEvent) {
  last = { alt: event.altKey, at: performance.now() }
}

if (typeof window !== 'undefined') {
  window.addEventListener('click', note, true)
  window.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Enter') note(event)
    },
    true,
  )
}

export function openingBeside(): boolean {
  const beside = last.alt && performance.now() - last.at < WINDOW_MS
  last = { alt: false, at: 0 }
  return beside
}

export function openNextBeside(): void {
  last = { alt: true, at: performance.now() }
}
