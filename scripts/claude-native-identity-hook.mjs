let raw = ''
for await (const chunk of process.stdin) {
  raw += chunk
  if (Buffer.byteLength(raw) > 65536) process.exit(2)
}
const response = await fetch(process.argv[2], {
  method: 'POST',
  body: JSON.stringify({
    raw,
    native: JSON.parse(raw),
    claudePid: process.env.CLAUDE_PID ?? null,
    jobDirectory: process.env.CLAUDE_JOB_DIR ?? null,
    hookPid: process.pid,
    hookParentPid: process.ppid,
  }),
  signal: AbortSignal.timeout(2000),
})
if (response.status !== 204) process.exit(2)
