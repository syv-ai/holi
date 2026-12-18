export function Churn({
  added,
  removed,
}: {
  added: number
  removed: number
}): React.JSX.Element | null {
  if (added === 0 && removed === 0) return null
  return (
    <span className="ml-1 whitespace-nowrap tabular-nums">
      {added > 0 && <span className="text-diff-added-foreground">+{added}</span>}
      {added > 0 && removed > 0 && ' '}
      {removed > 0 && <span className="text-diff-removed-foreground">−{removed}</span>}
    </span>
  )
}
