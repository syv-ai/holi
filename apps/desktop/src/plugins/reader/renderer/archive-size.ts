import type JSZip from 'jszip'

interface ArchiveLimits {
  maxEntries: number
  maxEntryBytes: number
  maxTotalBytes: number
}

const MB = 1024 * 1024

const LIMITS: ArchiveLimits = { maxEntries: 4000, maxEntryBytes: 32 * MB, maxTotalBytes: 256 * MB }

const UNREADABLE = 'It is not an archive that can be unpacked.'

class Refused extends Error {}

class Budget {
  private total = 0

  constructor(private readonly limits: ArchiveLimits) {}

  entries(count: number): void {
    if (count > this.limits.maxEntries)
      throw new Refused(`It holds too many files (${count}) to open.`)
  }

  entry(): (bytes: number) => void {
    let entry = 0
    return (bytes) => {
      entry += bytes
      this.total += bytes
      if (entry > this.limits.maxEntryBytes || this.total > this.limits.maxTotalBytes)
        throw new Refused('It unpacks too large to open.')
    }
  }
}

type Streamable = { internalStream(type: 'uint8array'): JSZip.JSZipStreamHelper<Uint8Array> }

export async function checkOfficeArchive(
  bytes: Uint8Array<ArrayBuffer>,
  limits: ArchiveLimits = LIMITS,
): Promise<void> {
  const { default: JSZip } = await import('jszip')
  const budget = new Budget(limits)
  let zip
  try {
    zip = await JSZip.loadAsync(bytes)
  } catch {
    throw new Refused(UNREADABLE)
  }
  const files = Object.values(zip.files)
  budget.entries(files.length)
  for (const file of files) {
    const count = budget.entry()
    await new Promise<void>((resolve, reject) => {
      const stream = (file as unknown as Streamable).internalStream('uint8array')
      stream
        .on('data', (chunk) => {
          try {
            count(chunk.byteLength)
          } catch (refused) {
            stream.pause()
            reject(refused)
          }
        })
        .on('error', () => reject(new Refused(UNREADABLE)))
        .on('end', () => resolve())
        .resume()
    })
  }
}

export async function checkBookArchive(
  bytes: Uint8Array<ArrayBuffer>,
  limits: ArchiveLimits = LIMITS,
): Promise<void> {
  const { BlobReader, ZipReader, configure } = await import('./vendor/foliate/vendor/zip.js')
  configure({ useWebWorkers: false })
  const budget = new Budget(limits)
  const reader = new ZipReader(new BlobReader(new Blob([bytes])))
  const stopped: { by?: unknown } = {}
  try {
    const files = await reader.getEntries()
    budget.entries(files.length)
    for (const file of files) {
      const count = budget.entry()
      await file.getData(
        new WritableStream<Uint8Array>({
          write(chunk) {
            try {
              count(chunk.byteLength)
            } catch (refused) {
              stopped.by = refused
              throw refused
            }
          },
        }),
      )
    }
  } catch (error) {
    if (error instanceof Refused) throw error
    throw stopped.by ?? new Refused(UNREADABLE)
  } finally {
    await reader.close()
  }
}
