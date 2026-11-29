const operations = new Set([
  'workflow',
  'old-app-exit',
  'new-process-discovery',
  'native-identity',
  'installed-build-read',
  'codesign-verify',
  'codesign-team',
  'candidate-read',
  'candidate-validate',
  'first-target-observation',
])
const signals = new Set([
  'SIGABRT',
  'SIGALRM',
  'SIGBUS',
  'SIGCHLD',
  'SIGCONT',
  'SIGFPE',
  'SIGHUP',
  'SIGILL',
  'SIGINT',
  'SIGKILL',
  'SIGPIPE',
  'SIGQUIT',
  'SIGSEGV',
  'SIGSTOP',
  'SIGTERM',
  'SIGTSTP',
  'SIGTTIN',
  'SIGTTOU',
  'SIGUSR1',
  'SIGUSR2',
])
const errorTypes = new Set(['AbortError', 'AssertionError', 'Error', 'RangeError', 'TypeError'])

export function formatUpgradeFailure(operation, error) {
  const diagnostic = {
    operation: operations.has(operation) ? operation : 'workflow',
    type: errorTypes.has(error?.name) ? error.name : 'Error',
    exitCode: Number.isInteger(error?.code)
      ? error.code
      : Number.isInteger(error?.exitCode)
        ? error.exitCode
        : null,
    signal: signals.has(error?.signal) ? error.signal : null,
  }
  const line = error?.stack?.match(/run-connection-upgrade\.mjs:(\d+):\d+/)?.[1]
  if (line) diagnostic.line = line
  return diagnostic
}
