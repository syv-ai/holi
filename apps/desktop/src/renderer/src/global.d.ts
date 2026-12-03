import type { VaultSnapshot } from '@holi/shared'
import type { SyncState } from '../../main/vault/active-vault'
import type { HeldBackFile } from '../../main/vault/large-files'
import type { PluginEvent } from '../../main/plugin-host/events'
import type { UpdateStatus } from '../../main/updates/state'
import type { ActivityEntry } from '../../main/activity/log'
import type { AppLogEntry } from '../../main/logs/app-log'
import type { TerminalEvent } from '../../main/terminal/terminals'
import type { TrpcEnvelope, TrpcOpWire } from './lib/ipc-link'
import type { SkillsUpdated } from '../../main/capabilities/vault-caps'

declare global {
  interface Window {
    /** The one preload seam: tRPC plus the pushes and native calls it cannot
     *  carry. */
    holi: {
      trpc(op: TrpcOpWire): Promise<TrpcEnvelope>
      vault: {
        /** Each returns its unsubscribe closure. */
        onSnapshot(cb: (event: { remote: string; snapshot: VaultSnapshot }) => void): () => void
        onSyncState(cb: (event: { remote: string; state: SyncState }) => void): () => void
        /** The large-file gate's held-back set; empty clears the callout. */
        onHeldBack(cb: (event: { remote: string; files: HeldBackFile[] }) => void): () => void
        /** The paths a commit took, or null when a merged pull may have
         *  moved any file's history. */
        onCommitted(cb: (event: { remote: string; paths: string[] | null }) => void): () => void
        /** The files someone else changed since this person last looked,
         *  whole, on every change. */
        onUnread(cb: (event: { remote: string; paths: string[] }) => void): () => void
        /** GitHub named more of the vault's commit authors: the activity
         *  feed's faces changed though its commits did not. */
        onCommitAuthors(cb: (event: { remote: string }) => void): () => void
        /**
         * Main is quitting and wants the buffer on disk before it commits.
         * Freeze editors and write every dirty buffer, then acknowledge the
         * request. Failed or timed-out saves cancel quit and release the lock.
         */
        onFlushRequest(cb: (request: { id: string }) => void): () => void
        onFlushCancelled(cb: (request: { id: string }) => void): () => void
        flushDone(id: string, error?: string): void
        /** What the skills update the vault ran on open changed. */
        onSkillsUpdated(cb: (notice: SkillsUpdated & { remote: string }) => void): () => void
        /** Main asks for a vault path in a tab: a clicked reminder's task,
         *  `holi docs open`, a Holi link (with a heading to scroll to). Fans to
         *  a vault switch (if the path lives elsewhere) + `openDocumentAtom`.
         *  `focus: false` (`holi docs screenshot`) leaves the caret where it
         *  is. Returns its unsubscribe. */
        onOpen(
          cb: (payload: {
            remote: string
            path: string
            heading?: string
            kind?: 'directory'
            focus?: boolean
          }) => void,
        ): () => void
        /** Main asks a plugin to act after switching to the event's vault. */
        onNavigate(
          cb: (request: { remote: string; plugin: string; name: string; payload: unknown }) => void,
        ): () => void
        /** This window has landed its vault: main may send the opens it held. */
        openReady(): void
        /** Main asks where a path's tab is drawn, for `holi docs screenshot`.
         *  Answer with `located`, by the same id: the tab's rect in CSS
         *  pixels, or why there is none. */
        onLocate(cb: (request: { id: string; path: string }) => void): () => void
        located(
          answer:
            | { id: string; rect: { x: number; y: number; width: number; height: number } }
            | { id: string; error: string },
        ): void
      }
      /** Plugin events (docs/architecture.md, Plugins). Main sends on
       *  `plugin:<id>` only for a vault that runs the plugin; the renderer's
       *  messages are dropped unless they are about the open vault. */
      plugin: {
        /** Returns its unsubscribe. */
        on(id: string, cb: (event: PluginEvent) => void): () => void
        /** Ordered and fire-and-forget: a terminal's keystrokes ride it. */
        send(id: string, event: PluginEvent): void
      }
      /** The Developer menu, dev builds only. Returns its unsubscribe. */
      dev: {
        onTestOnboarding(cb: () => void): () => void
      }
      /** The application menu ran an item: the id of a row in the shortcut
       *  table (`lib/shortcuts.ts`). ⌘W is a menu accelerator, which fires
       *  before any keydown reaches the page, so Close Tab arrives here rather
       *  than as a key. Returns its unsubscribe. */
      menu: {
        onCommand(cb: (id: string) => void): () => void
      }
      /** Updating Holi itself: the updater's status, whole, on every change.
       *  Returns its unsubscribe. */
      updates: {
        onStatus(cb: (status: UpdateStatus) => void): () => void
      }
      /** The window went in or out of fullscreen, where macOS hides the
       *  traffic lights. Returns its unsubscribe. */
      window: {
        onFullScreen(cb: (fullScreen: boolean) => void): () => void
        /** Native visibility, including a window created hidden at login. */
        onVisible(cb: (visible: boolean) => void): () => void
        isVisible(): Promise<boolean>
      }
      /** The activity log, a line at a time as main writes it. Returns its
       *  unsubscribe. */
      activity: {
        onEntry(cb: (entry: ActivityEntry) => void): () => void
      }
      /** The application log, a line at a time as main keeps it. Returns
       *  its unsubscribe. */
      logs: {
        onEntry(cb: (entry: AppLogEntry) => void): () => void
      }
      /** The bottom panel's shells. Each returns its unsubscribe. */
      terminal: {
        onData(cb: (event: Extract<TerminalEvent, { kind: 'data' }>) => void): () => void
        onExit(cb: (event: Extract<TerminalEvent, { kind: 'exit' }>) => void): () => void
        onContext(cb: (event: Extract<TerminalEvent, { kind: 'context' }>) => void): () => void
      }
      openExternal(url: string): Promise<void>
      /** Reveal a local path — a vault's clone folder — in the system file
       *  manager (Finder on macOS), selected in its parent. */
      openPath(path: string): Promise<void>
      /** The absolute path of a `File` the user dropped on the window. */
      pathForFile(file: File): string
      /** Hand these absolute paths to the OS as a native file drag. */
      startDrag(paths: string[]): void
      /** The app's colour scheme, so the native window (its glass, menus and
       *  scrollbars) is drawn to match. */
      setAppearance(scheme: 'light' | 'dark' | 'system'): void
      /** Show this PNG data URL as the dock's icon (macOS). */
      setDockIcon(pngDataUrl: string): void
      /** Native "save as" for something made from the vault file `path`.
       *  Presents a save sheet beside it, named after it with `extension`
       *  (Downloads when `path` is not in the vault); resolves to the chosen
       *  absolute path, or null if the user cancelled. */
      showSaveDialog(input: {
        remote: string
        path: string
        extension: string
        filterName: string
      }): Promise<string | null>
      /** Pick a folder on disk: the destination for Copy/Move to Folder…. */
      chooseFolder(): Promise<string | null>
    }
  }
}

export {}
