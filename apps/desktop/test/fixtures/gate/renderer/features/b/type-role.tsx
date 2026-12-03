// Hand-assembled type and faded ink: the gate must flag each line marked below.
export function Hand({ live }: { live: boolean }): React.JSX.Element {
  const meta = `flex ${live ? 'gap-1' : 'gap-2'} text-xs text-muted-foreground`
  return (
    <div className="text-sm font-medium text-foreground">
      <h2 className="text-base font-semibold">{meta}</h2>
      <span className="text-foreground/70">faded</span>
      <span className="hover:text-muted-foreground/50">faded on hover</span>
    </div>
  )
}

// A role, a role with emphasis or its row's colour, state colour, a line height and
// text that takes its colour from its control: none may be flagged.
export function Fine(): React.JSX.Element {
  return (
    <div className="type-caption hover:text-foreground">
      <span className="type-body font-medium">a</span>
      <span className="type-caption text-foreground">b</span>
      <span className="text-sm font-medium">c</span>
      <span className="text-sm/6">d</span>
      <span className="bg-foreground/10 text-xs">e</span>
    </div>
  )
}
