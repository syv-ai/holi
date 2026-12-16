import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { StaticHtmlFrame } from '../rich-text/static-html-frame'

describe('StaticHtmlFrame', () => {
  it('renders static layout and SVG while removing active content and destinations', () => {
    const source =
      '<style>.diagram{display:grid}</style><div class="diagram">Diagram<svg viewBox="0 0 100 50"><defs><linearGradient id="g"><stop offset="0" /></linearGradient></defs><rect fill="url(#g)" width="20" height="20" /><use href="#shape"/><animate attributeName="href" to="https://invalid.test"/><foreignObject><p>Foreign</p></foreignObject><a href="https://invalid.test">SVG link</a></svg><script>window.ran=true</script><img src="https://invalid.test/image" onerror="window.ran=true"><a href="https://invalid.test">Link</a><form action="https://invalid.test"><input><button>Send</button></form><iframe srcdoc="bad"></iframe><meta http-equiv="refresh" content="0;url=https://invalid.test"></div>'
    const original = source
    render(<StaticHtmlFrame label="Diagram preview" source={source} />)
    const frame = screen.getByLabelText('Diagram preview') as HTMLIFrameElement
    const body = frame.contentDocument!.body
    expect(body.textContent).toContain('Diagram')
    expect(body.querySelector('style')?.textContent).toContain('display:grid')
    expect(body.querySelector('svg rect')?.getAttribute('fill')).toBe('url(#g)')
    expect(body.querySelector('svg use')?.getAttribute('href')).toBe('#shape')
    expect(
      body.querySelector('script,form,input,button,iframe,meta,foreignObject,animate'),
    ).toBeNull()
    expect(body.querySelector('a[href], [onerror], img[src]')).toBeNull()
    expect(document.body.textContent).not.toContain('DiagramSVG link')
    expect(source).toBe(original)
  })

  it('replaces previews without retaining old content and keeps empty previews usable', () => {
    const { rerender } = render(<StaticHtmlFrame label="Diagram preview" source="<p>First</p>" />)
    const frame = screen.getByLabelText('Diagram preview') as HTMLIFrameElement
    expect(frame.contentDocument!.body.textContent).toContain('First')
    rerender(<StaticHtmlFrame label="Diagram preview" source="<p>Second</p>" />)
    expect(frame.contentDocument!.body.textContent).toContain('Second')
    expect(frame.contentDocument!.body.textContent).not.toContain('First')
    rerender(<StaticHtmlFrame label="Diagram preview" source="<script>unsafe()</script>" />)
    expect(frame.contentDocument!.body.textContent).toContain('No static content')
  })
})
