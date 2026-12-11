import { render as rtlRender, type RenderOptions } from '@testing-library/react'
import type { ReactElement, ReactNode } from 'react'
import { TooltipProvider } from '@/components/ui/tooltip'

function Providers({ children }: { children: ReactNode }): React.JSX.Element {
  return <TooltipProvider delayDuration={0}>{children}</TooltipProvider>
}

export function render(ui: ReactElement, options?: Omit<RenderOptions, 'wrapper'>) {
  return rtlRender(ui, { wrapper: Providers, ...options })
}

export * from '@testing-library/react'
