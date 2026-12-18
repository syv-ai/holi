export const PCM_TAP = 'holi-pcm-tap'

export type TapMessage = { left: Float32Array; right: Float32Array } | 'flushed'

export const PCM_TAP_SOURCE = `
const BLOCK = 1024
class PcmTap extends AudioWorkletProcessor {
  constructor() {
    super()
    this.left = new Float32Array(BLOCK)
    this.right = new Float32Array(BLOCK)
    this.fill = 0
    this.port.onmessage = (event) => {
      if (event.data !== 'flush') return
      this.send()
      this.port.postMessage('flushed')
    }
  }
  send() {
    if (this.fill === 0) return
    const left = this.left.slice(0, this.fill)
    const right = this.right.slice(0, this.fill)
    this.fill = 0
    this.port.postMessage({ left, right }, [left.buffer, right.buffer])
  }
  process(inputs) {
    const input = inputs[0] || []
    const l = input[0]
    const r = input[1]
    const frames = l ? l.length : 128
    for (let i = 0; i < frames; i++) {
      this.left[this.fill] = l ? l[i] : 0
      this.right[this.fill] = r ? r[i] : 0
      this.fill++
      if (this.fill === BLOCK) this.send()
    }
    return true
  }
}
registerProcessor('${PCM_TAP}', PcmTap)
`
