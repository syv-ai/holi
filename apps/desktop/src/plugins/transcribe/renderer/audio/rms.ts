export function rms(samples: Float32Array, from = 0, to = samples.length): number {
  if (to <= from) return 0
  let sum = 0
  for (let i = from; i < to; i++) {
    const v = samples[i]!
    sum += v * v
  }
  return Math.sqrt(sum / (to - from))
}

export function toDb(value: number): number {
  return 20 * Math.log10(Math.max(value, 1e-10))
}

export function loudness(value: number): number {
  return Math.min(1, Math.max(0, (toDb(value) + 60) / 50))
}
