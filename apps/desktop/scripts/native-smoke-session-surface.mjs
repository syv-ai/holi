export function sessionTerminalTextExpression(id) {
  return (
    'document.querySelector(' +
    JSON.stringify('[data-session="' + id + '"]:not([hidden])') +
    ')?.querySelector(".xterm-rows")?.textContent'
  )
}
