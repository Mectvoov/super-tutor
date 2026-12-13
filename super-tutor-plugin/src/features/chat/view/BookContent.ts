import { guidedMode } from '@/core/interactive/GuidedAssessment';
import { decodeSurface, decodeSurfaceValue, type SurfaceDescription } from '@/core/interactive/SurfaceProtocol';
import { bookContract } from '@/core/surfaces/BookRegistry';
import type { BookBlock } from '@/core/surfaces/SurfaceModels';

interface Controls {
  get(name: string): string | undefined;
  put(name: string, value: string): void;
  mount(el: HTMLElement, surface: SurfaceDescription): void;
  media(path: string): string | undefined;
  progress(): string;
  topic(): string;
}

export function renderContent(parent: HTMLElement, block: BookBlock, api: Controls) {
  const spec = bookContract(block.type);
  if (!spec) { parent.createEl('p', { text: '未知内容类型' }); return; }
  const data = block.data ?? {};
  const details = parent.createEl('details');
  details.createEl('summary', { text: block.title || block.type });
  details.open = api.get('open') !== '0' && (block.type !== 'deep_dive' || api.get('open') === '1');
  details.ontoggle = () => api.put('open', details.open ? '1' : '0');
  const el = details.createDiv();
  const content = api.get('body') ?? block.content;
  const action = (name: string, fn: () => void) => { el.createEl('button', { text: name }).onclick = fn; };
  const show = (text: string) => el.createEl('p', { text });
  const mount = (value: unknown) => {
    const surface = typeof value === 'string' ? decodeSurface(value) : decodeSurfaceValue(value);
    if (guidedMode(block.type)) {
      const base = surface?.kind === 'quiz' ? surface : undefined;
      api.mount(el, {
        version: 1,
        kind: 'quiz',
        id: base?.id ?? `guided_${block.id}`,
        mode: block.type,
        title: base?.title ?? block.title,
        topicId: api.topic() || base?.topicId || undefined,
        subject: base?.subject ?? content.slice(0, 180),
        ...(base?.hints ? { hints: base.hints } : {}),
      });
    } else if (surface) api.mount(el, surface);
    else show('组件无效，请重新生成。');
  };
  const asset = (ext: RegExp) => {
    const path = data.path ?? data.filename;
    if (typeof path !== 'string') return;
    return ext.test(path) ? api.media(path) : undefined;
  };
  switch (spec.controller) {
    case 'aside':
    case 'note':
    case 'prose': {
      const out = el.createEl(spec.controller === 'aside' ? 'blockquote' : 'p', { text: content });
      if (!spec.editable) break;
      const input = el.createEl('textarea', { attr: { 'aria-label': '编辑个人版本' } });
      input.value = content;
      const history = [content];
      let cursor = 0;
      const apply = () => {
        input.value = history[cursor];
        out.setText(input.value);
        api.put('body', input.value);
      };
      action('保存个人版本', () => { history.splice(++cursor, Infinity, input.value); apply(); });
      action('撤销', () => { if (cursor) { cursor--; apply(); } });
      action('重做', () => { if (cursor + 1 < history.length) { cursor++; apply(); } });
      break;
    }
    case 'source':
      el.createEl('pre').createEl('code', { text: content });
      action('复制代码', () => { void navigator.clipboard.writeText(content).catch(() => show('复制失败')); });
      break;
    case 'video': {
      const src = asset(/\.(mp4|webm|ogv)$/i);
      if (!src) { show(content || '需要本地视频'); break; }
      const video = el.createEl('video', { attr: { src, controls: '' } });
      video.onloadedmetadata = () => { video.currentTime = Number(api.get('time')) || 0; };
      video.onpause = () => api.put('time', String(video.currentTime));
      break;
    }
    case 'diagram': {
      const src = asset(/\.(png|jpe?g|webp|gif)$/i);
      if (src) el.createEl('img', { attr: { src, alt: content } });
      else mount(data.surface ?? (data.mermaid ? { version: 1, kind: 'mermaid', id: 'diagram', diagram: data.mermaid } : content));
      break;
    }
    case 'experiment': mount(data.surface ?? content); break;
    case 'progress': {
      const result = show(api.progress());
      action('刷新学习证据', () => result.setText(api.progress()));
      break;
    }
    case 'correction': show(api.progress());
      if (!content) break;
      mount(data.surface ?? { version: 1, kind: 'quiz', id: 'review', subject: content.slice(0, 180) });
      break;
    case 'baseline':
    case 'diagnose':
    case 'check':
    case 'exam':
    case 'recall':
      show(content);
      mount(data.surface ?? { version: 1, kind: 'quiz', id: 'question', subject: content.slice(0, 180),
        topicId: api.topic() || undefined, hints: data.hints });
      break;
    case 'disclosure':
      show(content);
      if (typeof data.answer === 'string') {
        const answer = show(data.answer);
        answer.hidden = api.get('answer') !== '1';
        action('显示或隐藏解析', () => { answer.hidden = !answer.hidden; api.put('answer', answer.hidden ? '0' : '1'); });
      }
      break;
    case 'sequence':
    case 'cards':
    case 'outline':
    case 'relations': {
      const raw = spec.controller === 'cards' ? data.cards : spec.controller === 'sequence' ? data.events
        : spec.controller === 'outline' ? data.subsections : data.nodes;
      if (!Array.isArray(raw) || !raw.length) { show(content); break; }
      const items = (raw as unknown[]).map(value => {
        const item = value && typeof value === 'object' ? value as Record<string, unknown> : {};
        const front = [item.front, item.title, item.label, item.date].find(v => typeof v === 'string');
        const back = [item.back, item.body, item.description, item.detail, value].find(v => typeof v === 'string');
        return { front, back };
      });
      if (block.type === 'section') show(content);
      const display = show('');
      let current = Number(api.get('item')) || 0;
      const select = (i: number) => {
        current = i;
        display.setText(items[i]?.back ?? content);
        api.put('item', String(i));
      };
      items.forEach((item, i) => action(item.front ?? String(i + 1), () => select(i)));
      if (block.type !== 'flash_cards' || api.get('item')) select(Math.min(current, items.length - 1));
      if (block.type === 'flash_cards') action('隐藏答案', () => { display.empty(); api.put('item', ''); });
      if (block.type === 'timeline') action('下一事件', () => select((current + 1) % items.length));
      break;
    }
  }
}
