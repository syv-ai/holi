import { BrandMark } from '@/composites/brand-mark'

export function Splash(): React.JSX.Element {
  return (
    <div className="flex h-screen w-full flex-col items-center justify-center gap-6 bg-background text-foreground">
      <BrandMark size="lg" />
      <span
        role="status"
        aria-label="Loading"
        className="size-1.5 rounded-full bg-primary motion-pulse"
      />
    </div>
  )
}
