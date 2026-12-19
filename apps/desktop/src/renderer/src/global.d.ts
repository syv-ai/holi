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
    holi: {
      trpc(op: TrpcOpWire): Promise<TrpcEnvelope>
      vault: {
        onSnapshot(cb: (event: { remote: string; snapshot: VaultSnapshot }) => void): () => void
        onSyncState(cb: (event: { remote: string; state: SyncState }) => void): () => void
        onHeldBack(cb: (event: { remote: string; files: HeldBackFile[] }) => void): () => void
        onCommitted(cb: (event: { remote: string; paths: string[] | null }) => void): () => void
        onCommitAuthors(cb: (event: { remote: string }) => void): () => void
        onFlushRequest(cb: (request: { id: string; purpose?: 'window-close' }) => void): () => void
        onFlushCancelled(cb: (request: { id: string }) => void): () => void
        flushDone(id: string, error?: string): void
        onSkillsUpdated(cb: (notice: SkillsUpdated & { remote: string }) => void): () => void
        onOpen(
          cb: (payload: {
            remote: string
            path: string
            heading?: string
            kind?: 'directory'
            focus?: boolean
            requestId?: string
            provenance?: 'displayed-only' | 'user'
          }) => void,
        ): () => void
        onNavigate(
          cb: (request: {
            remote: string
            plugin: string
            name: string
            payload: unknown
            provenance?: 'displayed-only' | 'user'
          }) => void,
        ): () => void
        openReady(): void
        canOpen(id: string): Promise<boolean>
        openDone(id: string, error?: string): void
        onLocate(cb: (request: { id: string; remote: string; path: string }) => void): () => void
        located(
          answer:
            | { id: string; rect: { x: number; y: number; width: number; height: number } }
            | { id: string; error: string },
        ): void
      }
      plugin: {
        on(id: string, cb: (event: PluginEvent) => void): () => void
        send(id: string, event: PluginEvent): void
      }
      dev: {
        onTestOnboarding(cb: () => void): () => void
      }
      menu: {
        onCommand(cb: (id: string) => void): () => void
      }
      updates: {
        onStatus(cb: (status: UpdateStatus) => void): () => void
      }
      window: {
        onFullScreen(cb: (fullScreen: boolean) => void): () => void
        onVisible(cb: (visible: boolean) => void): () => void
        isVisible(): Promise<boolean>
      }
      activity: {
        onEntry(cb: (entry: ActivityEntry) => void): () => void
      }
      logs: {
        onEntry(cb: (entry: AppLogEntry) => void): () => void
      }
      terminal: {
        onData(cb: (event: Extract<TerminalEvent, { kind: 'data' }>) => void): () => void
        onExit(cb: (event: Extract<TerminalEvent, { kind: 'exit' }>) => void): () => void
        onContext(cb: (event: Extract<TerminalEvent, { kind: 'context' }>) => void): () => void
      }
      openExternal(url: string): Promise<void>
      openPath(path: string): Promise<void>
      pathForFile(file: File): string
      startDrag(paths: string[]): void
      setAppearance(scheme: 'light' | 'dark' | 'system'): void
      setDockIcon(pngDataUrl: string): void
      setVimKeyRepeat(vim: boolean): void
      showSaveDialog(input: {
        remote: string
        path: string
        extension: string
        filterName: string
      }): Promise<string | null>
      chooseFolder(): Promise<string | null>
    }
  }
}

export {}
