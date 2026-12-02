/** Complete the authorized quit after teardown, handing a ready update to its installer first. */
export async function finishQuit(options: {
  installOnQuit(): Promise<boolean>
  quit(): void
}): Promise<void> {
  if (await options.installOnQuit()) return
  options.quit()
}
