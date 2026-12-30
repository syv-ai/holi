const glyphs = new Set([' ', '█', '▀', '▄'])
const dark = new Set(['█', '▀', '▄'])

export function parseQrTranscript(stderr: string): string[] | null {
  if (stderr.length > 65_536) return null
  const lines = stderr.split(/\r?\n/)
  const blocks: string[][] = []
  let block: string[] = []
  for (const line of lines) {
    if (line.length >= 21 && line.length <= 177 && [...line].every((glyph) => glyphs.has(glyph))) {
      block.push(line)
    } else {
      if (block.length) blocks.push(block)
      block = []
    }
  }
  if (block.length) blocks.push(block)
  const rows = blocks.find((candidate) => candidate.length >= 11 && candidate.length <= 89)
  if (!rows || rows.length < 11) return null
  const width = rows[0]!.length
  if (rows.length !== Math.ceil(width / 2) || rows.some((row) => row.length !== width)) return null
  const matrix = Array.from({ length: width }, (_, y) =>
    Array.from({ length: width }, (_, x) => {
      const glyph = rows[Math.floor(y / 2)]![x]!
      return dark.has(glyph) && (y % 2 === 0 ? glyph !== '▄' : glyph !== '▀')
    }),
  )
  const quiet = 4
  const size = width + quiet * 2
  const paths: string[] = []
  matrix.forEach((row, y) =>
    row.forEach((filled, x) => {
      if (filled) paths.push(`M${x + quiet} ${y + quiet}h1v1h-1z`)
    }),
  )
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" role="img" aria-label="Proton sign-in QR code"><path fill="white" d="M0 0h${size}v${size}H0z"/><path fill="black" d="${paths.join('')}"/></svg>`,
  ]
}
