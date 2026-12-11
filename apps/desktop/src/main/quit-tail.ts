export async function finishQuit(options: {
  installOnQuit(): Promise<boolean>
  quit(): void
}): Promise<void> {
  if (await options.installOnQuit()) return
  options.quit()
}
