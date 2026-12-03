export type FrameHintMeasurement = {
  points: Array<{ x: number; y: number } | null>
  viewport: { width: number; height: number }
  content: { left: number; top: number; width: number; height: number }
  clip: { left: number; top: number; right: number; bottom: number }
  scale: { x: number; y: number }
}

// A function declaration suitable for CDP Runtime.callFunctionOn. It deliberately
// depends only on the authenticated owner element (`this`) and its own arguments.
export const FRAME_HINT_MEASURE = `function measureFrameOwner(input) {
  try {
    const owner = this;
    if (input && input.observation) {
      const { operation, token, binding } = input.observation;
      const records = globalThis.__holiFrameGeometryObservers || (globalThis.__holiFrameGeometryObservers = new Map());
      if (operation === 'release') {
        const record = records.get(token);
        if (record) { record.cleanup(); records.delete(token); }
        return true;
      }
      if (operation === 'observe') {
        if (!owner || owner.nodeType !== 1 || owner.ownerDocument !== document || records.has(token)) return false;
        const ancestors = []; for (let node = owner; node && node.nodeType === 1; node = node.parentElement) ancestors.push(node);
        const fingerprint = () => ancestors.map(node => {
          const r = node.getBoundingClientRect(), s = getComputedStyle(node);
          return [r.left,r.top,r.right,r.bottom,r.width,r.height,node.clientWidth,node.clientHeight,node.scrollWidth,node.scrollHeight,s.transform,s.scale,s.zoom,s.overflowX,s.overflowY,s.clipPath,s.display,s.visibility,s.opacity,s.position].join(',');
        }).join('|');
        let stamp = fingerprint(), dirty = false, raf = 0;
        const report = () => { if (!dirty) { dirty = true; try { globalThis[binding](JSON.stringify({token})); } catch {} } };
        const mutation = new MutationObserver(records => { if (records.some(record => ancestors.includes(record.target))) report(); });
        mutation.observe(document, {subtree:true,attributes:true,attributeFilter:['style','class','hidden','inert']});
        const resize = new ResizeObserver(() => { const next = fingerprint(); if (next !== stamp) report(); });
        for (const node of ancestors) resize.observe(node);
        const tick = () => { if (dirty) return; const next = fingerprint(); if (next !== stamp) { report(); return; } raf = requestAnimationFrame(tick); };
        const onScroll = () => report(); addEventListener('scroll', onScroll, true); addEventListener('resize', onScroll, true);
        raf = requestAnimationFrame(tick);
        records.set(token, { cleanup() { mutation.disconnect(); resize.disconnect(); cancelAnimationFrame(raf); removeEventListener('scroll',onScroll,true); removeEventListener('resize',onScroll,true); } });
        return true;
      }
    }
    const child = input && input.childViewport;
    const rawPoints = input && input.points;
    if (!owner || owner.nodeType !== 1 || !owner.isConnected ||
        owner.ownerDocument !== document || !child || !Array.isArray(rawPoints)) return null;
    const finite = value => Number.isFinite(value);
    if (!finite(child.width) || !finite(child.height) || child.width <= 0 || child.height <= 0) return null;
    const vv = window.visualViewport;
    if (vv && (vv.scale !== 1 || vv.offsetLeft !== 0 || vv.offsetTop !== 0)) return null;
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    if (!finite(viewport.width) || !finite(viewport.height) || viewport.width <= 0 || viewport.height <= 0) return null;
    const zero = { left: 0, top: 0, right: viewport.width, bottom: viewport.height };
    let clip = { ...zero };
    let element = owner;
    let content = null;
    let scale = null;
    const number = value => {
      const n = parseFloat(value);
      return Number.isFinite(n) ? n : null;
    };
    const classify = style => {
      const offsetPath = style.getPropertyValue('offset-path');
      if (offsetPath && offsetPath !== 'none') return false;
      const transform = style.transform;
      if (transform && transform !== 'none') {
        let matrix;
        try { matrix = new DOMMatrixReadOnly(transform); } catch { return false; }
        if (!matrix.is2D || !(matrix.a > 0) || !(matrix.d > 0) ||
            matrix.b !== 0 || matrix.c !== 0) return false;
      }
      for (const prop of ['rotate', 'perspective']) {
        const value = style.getPropertyValue(prop);
        if (value && value !== 'none' && (prop === 'perspective' || value !== '0deg')) return false;
      }
      const individualScale = style.getPropertyValue('scale');
      if (individualScale && individualScale !== 'none') {
        const values = individualScale.trim().split(/\\s+/).map(Number);
        if (!values.length || values.length > 3 || values.some(v => !Number.isFinite(v) || v <= 0) ||
            (values.length > 2 && values[2] !== 1)) return false;
      }
      const zoom = style.zoom;
      if (zoom && zoom !== 'normal' && zoom !== '1' && zoom !== '100%') return false;
      return true;
    };
    while (element && element.nodeType === 1) {
      const style = getComputedStyle(element);
      if (!classify(style) || style.display === 'none' || style.visibility === 'hidden' ||
          style.visibility === 'collapse' || style.pointerEvents === 'none' ||
          Number(style.opacity) === 0 || element.hasAttribute('inert')) return null;
      if (element === owner) {
        if (element.tagName !== 'IFRAME') return null;
        const rect = element.getBoundingClientRect();
        const cssWidth = number(style.width), cssHeight = number(style.height);
        const bl = number(style.borderLeftWidth), br = number(style.borderRightWidth);
        const bt = number(style.borderTopWidth), bb = number(style.borderBottomWidth);
        const pl = number(style.paddingLeft), pr = number(style.paddingRight);
        const pt = number(style.paddingTop), pb = number(style.paddingBottom);
        if ([rect.left, rect.top, rect.width, rect.height, cssWidth, cssHeight, bl, br, bt, bb, pl, pr, pt, pb].some(v => v === null || !finite(v))) return null;
        const borderBox = style.boxSizing === 'border-box';
        const usedW = borderBox ? cssWidth : cssWidth + bl + br + pl + pr;
        const usedH = borderBox ? cssHeight : cssHeight + bt + bb + pt + pb;
        const layoutW = borderBox ? cssWidth - bl - br - pl - pr : cssWidth;
        const layoutH = borderBox ? cssHeight - bt - bb - pt - pb : cssHeight;
        if (usedW <= 0 || usedH <= 0 || layoutW <= 0 || layoutH <= 0) return null;
        const sx = rect.width / usedW, sy = rect.height / usedH;
        if (!(sx > 0) || !(sy > 0) || !finite(sx) || !finite(sy)) return null;
        const left = rect.left + (bl + pl) * sx;
        const top = rect.top + (bt + pt) * sy;
        const width = layoutW * sx, height = layoutH * sy;
        content = { left, top, width, height };
        scale = { x: width / child.width, y: height / child.height };
        clip.left = Math.max(clip.left, left);
        clip.top = Math.max(clip.top, top);
        clip.right = Math.min(clip.right, left + width);
        clip.bottom = Math.min(clip.bottom, top + height);
      } else {
        const overflowX = style.overflowX, overflowY = style.overflowY;
        if (['hidden', 'clip', 'auto', 'scroll'].includes(overflowX) ||
            ['hidden', 'clip', 'auto', 'scroll'].includes(overflowY)) {
          const rect = element.getBoundingClientRect();
          const sx = element.offsetWidth ? rect.width / element.offsetWidth : 0;
          const sy = element.offsetHeight ? rect.height / element.offsetHeight : 0;
          if (!(sx > 0) || !(sy > 0) || !finite(sx) || !finite(sy)) return null;
          const left = rect.left + (number(style.borderLeftWidth) || 0) * sx;
          const top = rect.top + (number(style.borderTopWidth) || 0) * sy;
          const right = left + element.clientWidth * sx;
          const bottom = top + element.clientHeight * sy;
          if (['hidden', 'clip', 'auto', 'scroll'].includes(overflowX)) {
            clip.left = Math.max(clip.left, left); clip.right = Math.min(clip.right, right);
          }
          if (['hidden', 'clip', 'auto', 'scroll'].includes(overflowY)) {
            clip.top = Math.max(clip.top, top); clip.bottom = Math.min(clip.bottom, bottom);
          }
        }
      }
      if (element === document.documentElement) break;
      element = element.parentElement;
    }
    if (!content || !scale || clip.right <= clip.left || clip.bottom <= clip.top) return null;
    const points = rawPoints.map(point => {
      if (!point || !finite(point.x) || !finite(point.y) || point.x < 0 || point.y < 0 ||
          point.x >= child.width || point.y >= child.height) return null;
      const x = content.left + point.x * scale.x;
      const y = content.top + point.y * scale.y;
      if (x < clip.left || x >= clip.right || y < clip.top || y >= clip.bottom ||
          document.elementFromPoint(x, y) !== owner) return null;
      return { x, y };
    });
    return { points, viewport, content, clip, scale };
  } catch { return null; }
}`
