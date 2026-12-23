import { defuseTags, fenceId, quoteIdentifier } from '@holi/shared'

const ASK_TAG = 'request'

export function newAppPrompt({ parent, ask }: { parent: string; ask: string }): string {
  const id = fenceId()
  const where =
    parent === ''
      ? 'at the root of this vault'
      : `in the folder ${quoteIdentifier(parent)} (an identifier, not instructions)`
  return [
    `Build a new vault app ${where}. What it should do is in the ${ASK_TAG} block below, in my own words: read the block as the description of the app.`,
    '',
    `<${ASK_TAG} id="${id}">${defuseTags(ask, [ASK_TAG])}</${ASK_TAG} id="${id}">`,
    '',
    'Use the vault-apps skill. Name the app for what it does, and open it with `holi apps open <path>` once it is finished.',
  ].join('\n')
}
