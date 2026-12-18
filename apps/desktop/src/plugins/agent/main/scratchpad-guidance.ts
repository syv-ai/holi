import { SCRATCHPAD_GUIDANCE } from '../shared/scratchpad-guidance'

const output = JSON.stringify({
  hookSpecificOutput: {
    hookEventName: 'SessionStart',
    additionalContext: SCRATCHPAD_GUIDANCE,
  },
})

export const SCRATCHPAD_GUIDANCE_HOOK = `node -e "process.stdout.write(Buffer.from('${Buffer.from(output).toString('base64')}','base64'))"`
