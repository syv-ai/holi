/**
 * Claude Code's first run in a vault this machine just onboarded.
 *
 * Each vault has its own Claude Code config directory, so a new one is not
 * signed in. Holi marks the clone a trusted workspace there itself
 * (`docs/features/agent-config.md`), but the login is the person's. The
 * onboarding asks for that run here; the shell answers once the vault is open
 * and its agent is running, with a terminal on `claude /login` in the vault.
 */
import { atom } from 'jotai'

/** The vault whose first run is still owed, or null. */
export const claudeFirstRunAtom = atom<string | null>(null)
