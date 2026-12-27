export type NoteTool =
  { kind: 'read' } | { kind: 'search'; query: string } | { kind: 'propose'; replacement: string }
export type NoteAgentEvent =
  { kind: 'snapshot' | 'complete'; text: string } | { kind: 'error' | 'cancelled' }
export interface NoteAgentSession {
  start(
    prompt: string,
    tool: (input: NoteTool) => Promise<string>,
    onEvent: (event: NoteAgentEvent) => void,
  ): { cancel(): void }
  dispose(): void
}
