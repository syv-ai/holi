import { SCRATCHPAD_GUIDANCE } from '../shared/scratchpad-guidance'

const output = JSON.stringify({
  hookSpecificOutput: {
    hookEventName: 'SessionStart',
    additionalContext: SCRATCHPAD_GUIDANCE,
  },
})

// Base64 keeps the inline command valid in POSIX shells, cmd and PowerShell.
export const SCRATCHPAD_GUIDANCE_HOOK = `node -e "process.stdout.write(Buffer.from('${Buffer.from(output).toString('base64')}','base64'))"`
