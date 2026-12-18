import type { Debugger } from 'electron'
import { renderedHeadingAnchors } from '@holi/shared'
import type { MdxExecutionHeading } from './mdx-execution-contract'

const mdxExecutionInputWorld = 'holi-mdx-file-transfer-guard'
const mdxExecutionInputBinding = '__holiMdxActivate'

const denyFileTransfer = `(() => {
  const block = event => {
    if (!event.isTrusted) return;
    if (event.type === 'paste' && !Array.from(event.clipboardData?.items ?? []).some(item => item.kind === 'file')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  for (const type of ['dragenter', 'dragover', 'dragleave', 'dragexit', 'drop', 'paste']) window.addEventListener(type, block, { capture: true });
  window.addEventListener('click', event => {
    const anchor = event.composedPath().find(node => node instanceof HTMLAnchorElement);
    if (!anchor) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!event.isTrusted || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || anchor.hasAttribute('download')) return;
    const target = anchor.getAttribute('target');
    if (target && target !== '_self') return;
    const href = anchor.getAttribute('href');
    if (!href || href.length > 8192) return;
    try { globalThis.__holiMdxActivate(JSON.stringify({ href })); } catch {}
  }, { capture: true });
  window.addEventListener('auxclick', event => { if (event.isTrusted) { event.preventDefault(); event.stopImmediatePropagation(); } }, { capture: true });
  let nodes = [];
  let token = 0;
  Object.defineProperty(globalThis, '__holiMdxHeadings', { value: Object.freeze({
    capture() {
      nodes = [];
      const walker = document.createTreeWalker(document, NodeFilter.SHOW_ELEMENT);
      while (nodes.length < 1000 && walker.nextNode()) {
        const node = walker.currentNode;
        if (/^H[1-6]$/.test(node.tagName) && node.namespaceURI === 'http://www.w3.org/1999/xhtml') nodes.push(node);
      }
      return { token: ++token, headings: nodes.map(node => ({ id: node.id.slice(0, 8192), text: (node.textContent || '').slice(0, 8192) })) };
    },
    scroll(expected, index) {
      if (expected !== token || !Number.isInteger(index)) return false;
      const node = nodes[index];
      if (!node?.isConnected || node.ownerDocument !== document) return false;
      node.scrollIntoView({ block: 'start' });
      return true;
    }
  }) });
})();`

export function createMdxExecutionInput(options: {
  debug: Debugger
  documentUrl: string
  isCurrent(): boolean
  retire(): void
  activateLink(href: string): Promise<MdxExecutionHeading | null>
}) {
  const { debug } = options
  let frameId: string | undefined
  let contextId: number | undefined
  let mainContextId: number | undefined
  let failed = false
  const fail = () => {
    failed = true
    options.retire()
  }
  const assertCurrent = (expected = contextId, expectedMain = mainContextId) => {
    if (
      failed ||
      !options.isCurrent() ||
      (expected !== undefined && expected !== contextId) ||
      (expectedMain !== undefined && expectedMain !== mainContextId)
    )
      throw new Error('MDX input context is no longer current')
  }
  const command = async (method: string, params?: Record<string, unknown>) => {
    assertCurrent()
    const expected = contextId
    const expectedMain = mainContextId
    const result = await debug.sendCommand(method, params)
    assertCurrent(expected, expectedMain)
    return result
  }
  const activate = async (payload: unknown, expected: number) => {
    if (typeof payload !== 'string' || payload.length > 65_548) return
    let parsed: unknown
    try {
      parsed = JSON.parse(payload)
    } catch {
      return
    }
    if (!parsed || typeof parsed !== 'object' || !('href' in parsed)) return
    const href = (parsed as { href?: unknown }).href
    if (typeof href !== 'string' || !href || href.length > 8_192) return
    assertCurrent(expected)
    const result = await options.activateLink(href)
    assertCurrent(expected)
    if (!result || !result.current()) return
    const snapshot = await command('Runtime.evaluate', {
      expression: 'globalThis.__holiMdxHeadings.capture()',
      contextId: expected,
      returnByValue: true,
    })
    assertCurrent(expected)
    if (!result.current()) return
    const value = snapshot.result?.value
    if (
      snapshot.exceptionDetails ||
      !value ||
      !Number.isSafeInteger(value.token) ||
      !Array.isArray(value.headings) ||
      value.headings.length > 1_000 ||
      !value.headings.every(
        (heading: { id?: unknown; text?: unknown } | null) =>
          heading &&
          typeof heading.id === 'string' &&
          heading.id.length <= 8_192 &&
          typeof heading.text === 'string' &&
          heading.text.length <= 8_192,
      )
    )
      return
    const heading = result.heading.normalize('NFC')
    const anchors = renderedHeadingAnchors(value.headings)
    const explicit = anchors.findIndex(({ id }) => id !== '' && id.normalize('NFC') === heading)
    const index = explicit === -1 ? anchors.findIndex(({ slug }) => slug === heading) : explicit
    if (index === -1) return
    assertCurrent(expected)
    if (!result.current()) return
    await command('Runtime.evaluate', {
      expression: `globalThis.__holiMdxHeadings.scroll(${value.token}, ${index})`,
      contextId: expected,
      returnByValue: true,
    })
    assertCurrent(expected)
  }
  debug.on('message', (_event, method, params) => {
    if (method === 'Runtime.executionContextCreated') {
      const context = params.context
      if (
        frameId &&
        context?.name === mdxExecutionInputWorld &&
        context.auxData?.frameId === frameId
      ) {
        if (
          contextId !== undefined ||
          !Number.isSafeInteger(context.id) ||
          context.id <= 0 ||
          context.id === mainContextId ||
          context.auxData?.isDefault !== false ||
          context.auxData?.type !== 'isolated'
        )
          fail()
        else contextId = context.id
      } else if (context?.auxData?.isDefault === true && context.auxData?.frameId === frameId) {
        if (
          mainContextId !== undefined ||
          context.name !== '' ||
          !Number.isSafeInteger(context.id) ||
          context.id <= 0 ||
          context.id === contextId ||
          context.auxData?.type !== 'default'
        )
          fail()
        else mainContextId = context.id
      }
    }
    if (method === 'Runtime.executionContextDestroyed') {
      const destroyed = params.executionContextId
      if (contextId !== undefined && destroyed === contextId) fail()
      if (mainContextId !== undefined && destroyed === mainContextId) {
        mainContextId = undefined
        if (contextId !== undefined) fail()
      }
    }
    if (method === 'Runtime.executionContextsCleared') {
      mainContextId = undefined
      if (contextId !== undefined) fail()
    }
    if (method === 'Runtime.bindingCalled' && params.name === mdxExecutionInputBinding) {
      if (
        contextId === undefined ||
        !Number.isSafeInteger(params.executionContextId) ||
        params.executionContextId !== contextId
      ) {
        fail()
        return
      }
      void activate(params.payload, contextId).catch(() => undefined)
    }
  })
  return {
    async install() {
      await command('Page.enable')
      const tree = await command('Page.getFrameTree')
      const frame = tree.frameTree?.frame
      if (
        typeof frame?.id !== 'string' ||
        !frame.id ||
        frame.parentId ||
        frame.url !== options.documentUrl
      )
        throw new Error('MDX input main frame is unavailable')
      frameId = frame.id
      await command('Runtime.enable')
      if (mainContextId === undefined) throw new Error('MDX main context is unavailable')
      await command('Runtime.addBinding', {
        name: mdxExecutionInputBinding,
        executionContextName: mdxExecutionInputWorld,
      })
      await command('Page.addScriptToEvaluateOnNewDocument', {
        source: denyFileTransfer,
        worldName: mdxExecutionInputWorld,
        runImmediately: true,
      })
      if (contextId === undefined) throw new Error('MDX input context is unavailable')
      assertCurrent(contextId)
    },
    async launch(expression: string) {
      assertCurrent()
      if (mainContextId === undefined || contextId === undefined)
        throw new Error('MDX execution contexts are unavailable')
      return command('Runtime.evaluate', {
        expression,
        contextId: mainContextId,
        awaitPromise: true,
        returnByValue: true,
      })
    },
  }
}
