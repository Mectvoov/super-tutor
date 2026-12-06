import type { BoardDrawing, BoardNode, BoardPoint, SurfaceAction, SurfaceState } from '@/core/interactive/SurfaceProtocol';

const SVG = 'http://www.w3.org/2000/svg';

export function mountBoard(
  panel: HTMLElement,
  initial: Extract<SurfaceState, { kind: 'whiteboard' }>,
  dispatch: (action: SurfaceAction) => void,
): (next: SurfaceState) => void {
  let state = initial;
  let pendingLink: string | null = null;
  let mode = 'move';
  const root = panel.createDiv({ cls: 'super-tutor-surface-board' });
  const controls = root.createDiv({ cls: 'super-tutor-surface-actions' });
  const label = controls.createEl('input', { attr: { 'aria-label': 'Annotation text', placeholder: 'Annotation text or math', maxlength: '100' } });
  const button = (text: string, run: () => void) =>
    controls.createEl('button', { text, attr: { type: 'button' } }).addEventListener('click', run);
  const save = (drawing: BoardDrawing) => dispatch({ type: 'board-edit', drawing });
  const addNode = (shape: 'note' | 'circle') => {
    if (state.drawing.nodes.length >= 48) return;
    const index = state.drawing.nodes.length;
    const node = { id: crypto.randomUUID(), x: 60 + (index % 7) * 75, y: 45 + (Math.floor(index / 7) % 5) * 60,
      text: label.value.trim().slice(0, 100), shape };
    save({ ...state.drawing, nodes: [...state.drawing.nodes, node] });
    label.value = '';
  };
  button('Add note', () => addNode('note'));
  button('Add circle', () => addNode('circle'));
  const modeInput = controls.createEl('select', { attr: { 'aria-label': 'Whiteboard tool' } });
  for (const [value, text] of [['move', 'Move'], ['draw', 'Draw'], ['link', 'Connect'], ['rename', 'Edit annotation']]) {
    modeInput.createEl('option', { value, text });
  }
  modeInput.onchange = () => { mode = modeInput.value; pendingLink = null; };
  button('Undo', () => dispatch({ type: 'board-undo' }));
  button('Redo', () => dispatch({ type: 'board-redo' }));
  const boardStatus = root.createDiv({ attr: { role: 'status' } });
  const svg = panel.doc.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 600 340');
  svg.setAttribute('class', 'super-tutor-surface-canvas');
  svg.setAttribute('aria-label', 'Interactive whiteboard');
  root.append(svg);

  const position = (e: PointerEvent): BoardPoint => {
    const box = svg.getBoundingClientRect();
    return { x: Math.max(0, Math.min(600, 600 * (e.clientX - box.left) / Math.max(1, box.width))),
      y: Math.max(0, Math.min(340, 340 * (e.clientY - box.top) / Math.max(1, box.height))) };
  };
  const line = (points: readonly BoardPoint[], cls: string) => {
    const element = panel.doc.createElementNS(SVG, 'polyline');
    element.setAttribute('class', cls);
    element.setAttribute('points', points.map(p => `${p.x},${p.y}`).join(' '));
    svg.append(element);
    return element;
  };
  const chooseNode = (node: BoardNode): void => {
    if (mode === 'rename') {
      const text = label.value.trim().slice(0, 100);
      if (text) save({ ...state.drawing, nodes: state.drawing.nodes.map(item => item.id === node.id ? { ...item, text } : item) });
    } else if (mode === 'link') {
      if (pendingLink && pendingLink !== node.id) {
        const link = { from: pendingLink, to: node.id };
        const links = state.drawing.links;
        pendingLink = null;
        if (!links.some(item => item.from === link.from && item.to === link.to)) save({ ...state.drawing, links: [...links, link] });
      } else {
        pendingLink = node.id;
        boardStatus.setText('Select a second shape to connect.');
      }
    }
  };
  const render = () => {
    svg.replaceChildren();
    const { nodes, links, strokes } = state.drawing;
    const byId = new Map(nodes.map(node => [node.id, node]));
    for (const { from, to } of links) {
      const a = byId.get(from);
      const b = byId.get(to);
      if (a && b) line([a, b], 'super-tutor-surface-board-link');
    }
    for (const stroke of strokes) line(stroke, 'super-tutor-surface-board-stroke');
    for (const node of nodes) {
      const g = panel.doc.createElementNS(SVG, 'g');
      g.setAttribute('transform', `translate(${node.x} ${node.y})`);
      g.setAttribute('tabindex', '0');
      g.setAttribute('role', 'button');
      g.setAttribute('aria-label', node.text || 'Shape');
      const shape = panel.doc.createElementNS(SVG, node.shape === 'circle' ? 'circle' : 'rect');
      if (node.shape === 'circle') shape.setAttribute('r', '28');
      else {
        shape.setAttribute('x', '-48');
        shape.setAttribute('y', '-18');
        shape.setAttribute('width', '96');
        shape.setAttribute('height', '36');
        shape.setAttribute('rx', '6');
      }
      const caption = panel.doc.createElementNS(SVG, 'text');
      caption.setAttribute('text-anchor', 'middle');
      caption.setAttribute('dominant-baseline', 'central');
      caption.textContent = node.text.length > 18 ? `${node.text.slice(0, 17)}…` : node.text;
      g.append(shape, caption);
      svg.append(g);

      g.addEventListener('keydown', (event) => {
        const direction = { ArrowLeft: [-8, 0], ArrowRight: [8, 0], ArrowUp: [0, -8], ArrowDown: [0, 8] }[event.key];
        if (direction && mode === 'move') {
          event.preventDefault();
          const [dx, dy] = direction;
          const moved = { ...node, x: Math.min(600, Math.max(0, node.x + dx)), y: Math.min(340, Math.max(0, node.y + dy)) };
          save({ ...state.drawing, nodes: state.drawing.nodes.map(item => item.id === node.id ? moved : item) });
        } else if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          chooseNode(node);
        }
      });
      g.addEventListener('pointerdown', (event) => {
        if (mode !== 'move') { if (mode !== 'draw') chooseNode(node); return; }
        event.stopPropagation();
        const start = position(event);
        g.setPointerCapture(event.pointerId);
        const lifetime = new AbortController();
        const move = (next: PointerEvent) => {
          const at = position(next);
          g.setAttribute('transform', `translate(${node.x + at.x - start.x} ${node.y + at.y - start.y})`);
        };
        g.addEventListener('pointermove', move, { signal: lifetime.signal });
        g.addEventListener('pointercancel', () => { lifetime.abort(); render(); }, { once: true, signal: lifetime.signal });
        g.addEventListener('pointerup', (next) => {
          lifetime.abort();
          const at = position(next);
          const moved = { ...node, x: Math.min(600, Math.max(0, node.x + at.x - start.x)), y: Math.min(340, Math.max(0, node.y + at.y - start.y)) };
          save({ ...state.drawing, nodes: state.drawing.nodes.map(item => item.id === node.id ? moved : item) });
        }, { once: true, signal: lifetime.signal });
      });
    }
    boardStatus.setText(`${nodes.length} shapes · ${links.length} connections`);
  };

  svg.addEventListener('pointerdown', (event) => {
    if (mode !== 'draw' || state.drawing.strokes.length >= 48) return;
    svg.setPointerCapture(event.pointerId);
    const lifetime = new AbortController();
    const trail = [position(event)];
    const stroke = line(trail, 'super-tutor-surface-board-stroke');
    const move = (next: PointerEvent) => {
      if (trail.length >= 280) return;
      trail.push(position(next));
      stroke.setAttribute('points', trail.map(p => `${p.x},${p.y}`).join(' '));
    };
    svg.addEventListener('pointermove', move, { signal: lifetime.signal });
    svg.addEventListener('pointercancel', () => { lifetime.abort(); stroke.remove(); }, { once: true, signal: lifetime.signal });
    svg.addEventListener('pointerup', () => {
      lifetime.abort();
      save({ ...state.drawing, strokes: [...state.drawing.strokes, trail] });
    }, { once: true, signal: lifetime.signal });
  });
  render();
  return (next) => { if (next.kind === 'whiteboard') { state = next; render(); } };
}
