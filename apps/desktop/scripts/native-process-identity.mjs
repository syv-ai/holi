const validProcessText = (value) =>
  typeof value === 'string' &&
  value.trim().length > 0 &&
  !value.includes('\0') &&
  value.isWellFormed()

export const validNative = (identity) =>
  Number.isSafeInteger(identity?.pid) &&
  identity.pid > 1 &&
  identity.pid <= 0x7fffffff &&
  identity.pid !== identity.ppid &&
  Number.isSafeInteger(identity?.ppid) &&
  identity.ppid > 0 &&
  identity.ppid <= 0x7fffffff &&
  Number.isSafeInteger(identity?.pgid) &&
  identity.pgid > 0 &&
  identity.pgid <= 0x7fffffff &&
  validProcessText(identity?.start) &&
  validProcessText(identity?.command) &&
  identity.alive === true
