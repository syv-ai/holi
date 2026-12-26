export function pausedClaudeSetupExpression({ script, input }) {
  return `(() => {
    const { spawnSync } = require('node:child_process')
    const { isUtf8 } = require('node:buffer')
    const result = spawnSync(process.execPath, ['-e', ${JSON.stringify(script)}], {
      input: ${JSON.stringify(input)},
      timeout: 90000,
      maxBuffer: 65536,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    })
    const valid = result.stdout && isUtf8(result.stdout)
    return {
      status: result.status,
      error: result.error?.code ?? (valid ? null : 'ERR_INVALID_UTF8'),
      stdout: valid ? result.stdout.toString('utf8') : '',
      stderr: result.stderr?.toString('utf8').slice(-4000) ?? '',
      policy: process.pid,
    }
  })()`
}
