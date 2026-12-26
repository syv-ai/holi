export function descriptionHtml(description: string): string {
  const tag = description.search(/<[a-z]/i)
  if (tag !== -1 && description.includes('>', tag)) return description
  return description
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\n/g, '<br>')
}
