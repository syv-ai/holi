export function descriptionHtml(description: string): string {
  if (/<[a-z][^>]*>/i.test(description)) return description
  return description
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\n/g, '<br>')
}
