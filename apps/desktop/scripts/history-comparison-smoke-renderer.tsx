import { Provider, createStore } from 'jotai'
import '@/index.css'
import { createRoot } from 'react-dom/client'
import { TooltipProvider } from '@/components/ui/tooltip'
import { FileHistoryButton } from '@/features/history/file-history-button'
import { activeRemoteAtom } from '@/state/vaults'

const store = createStore()
store.set(activeRemoteAtom, window.historySmoke.remote)

function App() {
  return (
    <Provider store={store}>
      <TooltipProvider>
        <main className="flex h-screen w-screen flex-col gap-4 bg-background p-6 text-foreground">
          <h1 className="text-sm font-semibold">History comparison smoke</h1>
          <section className="flex flex-col gap-3" aria-label="File record detail">
            <div className="flex items-center justify-between gap-4">
              <div className="flex flex-col gap-1">
                <h2 className="text-sm font-medium">Comparison fixture</h2>
                <p className="text-muted-foreground text-xs">A production file history entry.</p>
              </div>
              <FileHistoryButton path={window.historySmoke.path} />
            </div>
          </section>
          <section aria-label="Archived file history" className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-4">
              <div className="flex flex-col gap-1">
                <h2 className="text-sm font-medium">Archived file</h2>
                <p className="text-muted-foreground text-xs">
                  A production history whose later revision deleted the file.
                </p>
              </div>
              <FileHistoryButton path="archived.md" />
            </div>
          </section>
        </main>
      </TooltipProvider>
    </Provider>
  )
}

createRoot(document.getElementById('root')!).render(<App />)

declare global {
  interface Window {
    historySmoke: { remote: string; path: string }
  }
}
