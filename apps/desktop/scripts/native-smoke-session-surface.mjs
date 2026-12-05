/** Browser expression for the selected, unparked session's terminal text. */
export function sessionTerminalTextExpression(id) {
  return (
    'document.querySelector(' +
    JSON.stringify('[data-session="' + id + '"]:not([hidden])') +
    ')?.querySelector(".xterm-rows")?.textContent'
  )
}
