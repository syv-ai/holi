export function runUnfinished(
  finishedAt: string | undefined,
  session: 'needs-you' | 'working' | 'idle' | undefined,
): boolean {
  return finishedAt === undefined || (session !== undefined && session !== 'idle')
}
