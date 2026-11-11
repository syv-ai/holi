/**
 * Which of its two lists the sidebar holds (docs/features/sidebar.md):
 * Documents, the vault's files, or Agents, the work being done for you. It
 * follows the app in front in the dock (Files, Agents). The agent plugin's
 * `agentsMode` supplies the Agents side; core owns this atom.
 *
 * Without an Agents side (no running plugin's `agentsMode.sidebar`) the mode
 * is always Documents: a plugin may still ask for Agents, and nothing moves.
 */
import { atom } from 'jotai'
import { atomWithStorage } from 'jotai/utils'
import { runningPluginsAtom } from './plugins'

export type AppMode = 'documents' | 'agents'

const storedAppModeAtom = atomWithStorage<AppMode>('holi.app-mode', 'documents')

/** Whether any running plugin draws an Agents side: the list Agents keeps
 *  in the sidebar, and Agents' own place in the dock. */
export const hasAgentsSideAtom = atom((get) =>
  get(runningPluginsAtom).some((plugin) => plugin.agentsMode?.sidebar !== undefined),
)

export const appModeAtom = atom(
  (get): AppMode => (get(hasAgentsSideAtom) ? get(storedAppModeAtom) : 'documents'),
  (_get, set, mode: AppMode) => set(storedAppModeAtom, mode),
)
