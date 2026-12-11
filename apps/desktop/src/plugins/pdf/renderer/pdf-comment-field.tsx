import { useEffect, useRef, useState } from 'react'
import { singleLine } from './pdf-viewer-config'
import { Textarea } from '@/components/ui/textarea'

export function PdfCommentField({
  input,
  send,
}: {
  input: HTMLInputElement
  send: HTMLButtonElement
}) {
  const [text, setText] = useState('')
  const fieldRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    const takeFocus = () => fieldRef.current?.focus()
    const sent = () => setText('')
    input.addEventListener('focus', takeFocus)
    send.addEventListener('click', sent)
    if (input.matches(':focus')) takeFocus()
    return () => {
      input.removeEventListener('focus', takeFocus)
      send.removeEventListener('click', sent)
    }
  }, [input, send])

  return (
    <Textarea
      ref={fieldRef}
      data-comment-field=""
      rows={1}
      placeholder={input.placeholder}
      value={text}
      onChange={(event) => {
        const next = singleLine(event.target.value)
        setText(next)
        input.value = next
        input.dispatchEvent(new Event('input', { bubbles: true }))
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
        event.preventDefault()
        if (!send.disabled) send.click()
      }}
    />
  )
}
