import { writeFileSync } from 'node:fs'

export async function finalizeElectronSmoke(options: {
  run(): Promise<Readonly<Record<string, unknown>>>
  cleanup(): Promise<void>
  closeWindow(): void
  exit(code: number): void
  reportPath: string
}): Promise<void> {
  const failures = new Set<unknown>()
  let report: Readonly<Record<string, unknown>> | undefined
  try {
    report = await options.run()
  } catch (error) {
    failures.add(error)
  }
  try {
    await options.cleanup()
  } catch (error) {
    failures.add(error)
  }
  try {
    options.closeWindow()
  } catch (error) {
    failures.add(error)
  }
  if (failures.size) throw new AggregateError([...failures], 'Dependency Electron smoke failed')
  writeFileSync(options.reportPath, JSON.stringify(report), { flag: 'wx' })
  options.exit(0)
}
