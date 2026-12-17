import { useState, useSyncExternalStore } from 'react'
import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react'
import { CodeXml, Eye } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useEditorActivity } from '@/hooks/use-editor-activity'
import { StaticHtmlFrame } from './static-html-frame'
import { AGENT_MARKER } from '../markdown'

export function HtmlBlockView(props: NodeViewProps) {
  const [sourceMode, setSourceMode] = useState(false)
  const activity = useEditorActivity(props.editor)
  const editorEditable = useSyncExternalStore(
    (listener) => {
      props.editor.on('update', listener)
      props.editor.on('transaction', listener)
      return () => {
        props.editor.off('update', listener)
        props.editor.off('transaction', listener)
      }
    },
    () => props.editor.isEditable,
  )
  const editable = editorEditable && activity.displayed
  const source = String(props.node.attrs.html ?? '')
  const rendered = props.node.attrs.rendered === true
  const agentMarker = source.trim() === AGENT_MARKER
  const update = (value: string) => {
    if (!props.editor.isEditable || !activity.displayed || !props.getPos) return
    const pos = props.getPos()
    if (typeof pos !== 'number') return
    const current = props.editor.state.doc.nodeAt(pos)
    if (current !== props.node) return
    props.editor.view.dispatch(
      props.editor.state.tr.setNodeMarkup(pos, undefined, { ...current.attrs, html: value }),
    )
  }
  if (agentMarker) {
    return (
      <NodeViewWrapper
        className="border-primary/30 bg-primary/5 my-3 flex flex-col gap-3 rounded-lg border border-dashed px-4 py-3"
        data-html-block-view=""
        role="status"
        aria-label="Sonnet is writing here"
      >
        <span className="text-primary text-sm font-medium">Sonnet is writing here…</span>
        <span className="bg-primary/15 h-2.5 w-11/12 animate-pulse rounded-full motion-reduce:animate-none" />
        <span className="bg-primary/15 h-2.5 w-4/5 animate-pulse rounded-full motion-reduce:animate-none" />
      </NodeViewWrapper>
    )
  }
  return (
    <NodeViewWrapper className="relative my-3" data-html-block-view="" contentEditable={false}>
      {rendered && (
        <div className="absolute right-2 top-2 z-10 flex gap-1 rounded-md bg-card p-1 shadow-sm">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={sourceMode ? 'Preview HTML' : 'Edit HTML source'}
                onClick={() => setSourceMode(!sourceMode)}
              >
                {sourceMode ? <Eye /> : <CodeXml />}
              </Button>
            </TooltipTrigger>
            <TooltipContent>{sourceMode ? 'Preview' : 'Source'}</TooltipContent>
          </Tooltip>
        </div>
      )}
      {rendered && !sourceMode && activity.displayed ? (
        <StaticHtmlFrame source={source} label="Static HTML block" />
      ) : (
        <Textarea
          aria-label="HTML source"
          readOnly={!editable}
          value={source}
          onChange={(event) => update(event.target.value)}
          onKeyDown={(event) => {
            if (!(event.metaKey || event.ctrlKey) || event.altKey) return
            const key = event.key.toLowerCase()
            if (key !== 'z' && key !== 'y') return
            event.preventDefault()
            event.stopPropagation()
            if (!props.editor.isEditable || !activity.displayed) return
            if (key === 'y' || event.shiftKey) props.editor.commands.redo()
            else props.editor.commands.undo()
          }}
        />
      )}
    </NodeViewWrapper>
  )
}
