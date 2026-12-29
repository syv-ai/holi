import { CapabilityError } from './capabilities/error'
import type { CapabilityContext, PluginCtx } from './plugin-api'

const SEND_GATE = { event: 'PreToolUse', matcher: 'Bash', script: 'google-send-gate' }

export type Outgoing = 'send' | 'reply' | 'respond' | 'api' | 'mail.send'

export type SendQuestion = (
  ctx: Pick<CapabilityContext, 'caller'>,
  outgoing: Outgoing,
) => Promise<void>

const SEND_GATE_FILE = `.claude/hooks/${SEND_GATE.script}.mjs`

const MAIL_GATE = '8d03e95347ca9bbbf439c928fb2a69ce5789245d5988bad053aa37c877741067'
const EVERY_VERB_GATE = '9f4f658041e1eb4b3019d1fd2f746538eb0d355831c3b809a392551a44b34b64'
const GENERIC_MAIL_GATE = '6d3c99e95b55ab66c455b248c687ac2167ac8d29611963f12b9674519734b130'

const ASKED_SINCE: Record<Outgoing, string> = {
  send: MAIL_GATE,
  reply: MAIL_GATE,
  respond: EVERY_VERB_GATE,
  api: EVERY_VERB_GATE,
  'mail.send': GENERIC_MAIL_GATE,
}

const UPDATE = 'run `holi skills update`, or ask the person to choose Update skills in Holi'

const FROM_HISTORY = `ask the person to bring back Holi's ${SEND_GATE_FILE} from the vault's git history`

const refusal = (why: string, fix: string): CapabilityError =>
  new CapabilityError(
    'FORBIDDEN',
    `Holi cannot confirm that the person is asked before this goes out: ${why}`,
    `${fix}. Until then the person can do this in Holi's Mail or Calendar; \`holi google draft\` leaves a mail ready for them`,
  )

const updateHoli = (): CapabilityError =>
  refusal(
    `${SEND_GATE_FILE} is from a newer Holi than the one on this machine`,
    `ask the person to update Holi; if Holi is up to date, ${FROM_HISTORY}`,
  )

const FAULTS: Record<string, (file: string, setting: string) => CapabilityError> = {
  elsewhere: (root) =>
    refusal(
      'the vault settings may not apply where this command ran',
      `ask the person to start a session in ${root}`,
    ),
  unreadable: (file) =>
    refusal(`${file} cannot be read`, `ask the person to correct ${file}, then ${UPDATE}`),
  rejected: (file, setting) =>
    refusal(
      `${setting} in ${file} has a value that Claude Code is not known to accept`,
      `ask the person to correct ${setting} in ${file} or take it out, or to update Holi if the value is right`,
    ),
  'hooks-off': (file) =>
    refusal(`${file} turns hooks off`, `ask the person to take disableAllHooks out of ${file}`),
  'no-script': (file) =>
    refusal(`${file} is missing`, `${UPDATE}; if it is still missing then, ${FROM_HISTORY}`),
  changed: (file) =>
    refusal(
      `the ${SEND_GATE.script} hook in ${file} is not as Holi writes it`,
      `ask the person to take that hook out of ${file}, then ${UPDATE}`,
    ),
  linked: (file) =>
    refusal(
      `${file} is behind a link that Holi does not follow`,
      `ask the person to put a real file or folder in place of the link, then ${UPDATE}`,
    ),
  'not-wired': (file) => refusal(`${file} does not have the ${SEND_GATE.script} hook`, UPDATE),
}

const notChecked = (): CapabilityError =>
  refusal('the check itself failed', 'ask the person to open the vault again')

const isAnswer = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object'

export function sendQuestion(call: PluginCtx['call']): SendQuestion {
  return async ({ caller }, outgoing) => {
    if (caller?.answered === true) return
    if (caller?.asks !== true)
      throw new CapabilityError(
        'FORBIDDEN',
        'The person did not say yes to exactly this command, or that yes is used or too old',
        "do not retry; tell the person, who can do this in Holi's Mail or Calendar. `holi google draft` leaves a mail ready for them",
      )
    const { inHoliSession, cwd } = caller
    const answer = await call('agent.wiredHook', {
      ...SEND_GATE,
      inHoliSession,
      cwd,
      since: ASKED_SINCE[outgoing],
    }).catch(() => null)
    if (!isAnswer(answer)) throw notChecked()
    const { standing } = answer
    if (standing === 'newer') throw updateHoli()
    if (answer.wired !== true)
      throw (
        FAULTS[String(answer.why)]?.(String(answer.file), String(answer.setting)) ?? notChecked()
      )
    if (standing === 'not-shipped')
      throw refusal(
        `${SEND_GATE_FILE} is not a version Holi shipped`,
        `${FROM_HISTORY}, then ${UPDATE}`,
      )
    if (standing === 'before')
      throw refusal(`${SEND_GATE_FILE} is too old to ask about this command`, UPDATE)
    if (standing !== 'since') throw notChecked()
  }
}
