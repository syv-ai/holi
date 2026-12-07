import { readFile, readdir, readlink } from 'node:fs/promises'

async function processStat(directory) {
  const value = await readFile(`${directory}/stat`, 'utf8')
  const fields = value.slice(value.lastIndexOf(')') + 2).split(' ')
  return {
    state: fields[0],
    ppid: Number(fields[1]),
    group: Number(fields[2]),
    sid: Number(fields[3]),
    tty: Number(fields[4]),
    startTicks: fields[19],
  }
}

async function processRows(observe) {
  const entries = (await readdir('/proc')).filter((name) => /^[1-9]\d*$/.test(name))
  const rows = []
  for (const entry of entries) {
    try {
      const row = await observe(`/proc/${entry}`, Number(entry))
      if (row !== null) rows.push(row)
    } catch (error) {
      if (!['ENOENT', 'ESRCH'].includes(error.code)) throw error
    }
  }
  return rows.sort((a, b) => a.pid - b.pid)
}

export async function listNativeCodex(executable, { binding = false } = {}) {
  return processRows(async (directory, pid) => {
    const before = await processStat(directory)
    const path = await readlink(`${directory}/exe`).catch((error) => {
      if (['EACCES', 'EPERM'].includes(error.code)) return null
      throw error
    })
    if (path !== executable && path !== `${executable} (deleted)`) return null
    const identity = { pid, ...before, executable: path }
    delete identity.state
    if (binding) {
      const env = await readFile(`${directory}/environ`, 'utf8')
      for (const key of ['CODEX_HOME', 'HOLI_AGENT_SESSION', 'HOLI_AGENT_VAULT_ROOT'])
        identity[key] = env
          .split('\0')
          .find((item) => item.startsWith(`${key}=`))
          ?.slice(key.length + 1)
      identity.cwd = await readlink(`${directory}/cwd`)
      identity.networkNamespace = await readlink(`${directory}/ns/net`)
      identity.stdin = await readlink(`${directory}/fd/0`)
    }
    const after = await processStat(directory)
    return before.startTicks === after.startTicks && !['Z', 'X'].includes(after.state)
      ? identity
      : null
  })
}

export async function listPidNamespace(namespace) {
  return processRows(async (directory, pid) => {
    const link = await readlink(`${directory}/ns/pid`).catch((error) => {
      if (['EACCES', 'EPERM'].includes(error.code)) return null
      throw error
    })
    return link === namespace ? { pid } : null
  })
}

export async function listPtySession(pid) {
  return processRows(async (directory, member) => {
    const { sid, startTicks } = await processStat(directory)
    return sid === pid ? { pid: member, startTicks } : null
  })
}
