import { SerializeAddon } from '@xterm/addon-serialize'
import { Terminal } from '@xterm/headless'

const SCROLLBACK = 5_000

type TerminalSnapshot = { state: string; through: number }

export class TerminalMirror {
  private term: Terminal | null
  private addon: SerializeAddon
  private received = 0
  private parsed = 0
  private snapshots = new Set<(snapshot: TerminalSnapshot) => void>()

  constructor(cols?: number, rows?: number) {
    this.term = new Terminal({
      cols,
      rows,
      scrollback: SCROLLBACK,
      allowProposedApi: true,
    })
    this.addon = new SerializeAddon()
    this.term.loadAddon(this.addon)
  }

  write(data: string): number {
    const sequence = ++this.received
    this.term?.write(data, () => {
      this.parsed = sequence
    })
    return sequence
  }

  onTitle(cb: (title: string) => void): void {
    this.term?.onTitleChange(cb)
  }

  resize(cols: number, rows: number): void {
    this.term?.resize(Math.max(1, cols), Math.max(1, rows))
  }

  async serialize(): Promise<string> {
    return (await this.snapshot()).state
  }

  snapshot(): Promise<TerminalSnapshot> {
    const term = this.term
    if (!term) return Promise.resolve({ state: '', through: this.parsed })
    return new Promise((resolve) => {
      this.snapshots.add(resolve)
      term.write('', () => {
        if (!this.snapshots.delete(resolve)) return
        resolve({ state: this.addon.serialize(), through: this.parsed })
      })
    })
  }

  serializeNow(): string {
    return this.term ? this.addon.serialize() : ''
  }

  dispose(): void {
    for (const resolve of this.snapshots) resolve({ state: '', through: this.parsed })
    this.snapshots.clear()
    this.term?.dispose()
    this.term = null
  }
}
