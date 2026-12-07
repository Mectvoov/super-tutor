export type EcosystemTarget = 'canvas' | 'excalidraw';
export type EcosystemOperation =
  | { action: 'add'; id: string; x: number; y: number; text?: string; file?: string; shape?: 'rectangle' | 'ellipse' | 'diamond' }
  | { action: 'edit'; id: string; text: string }
  | { action: 'move'; id: string; x: number; y: number }
  | { action: 'delete'; id: string }
  | { action: 'connect'; id: string; from: string; to: string };

export interface EcosystemRequest {
  target: EcosystemTarget;
  action: 'status' | 'open' | 'read' | 'create' | 'patch';
  path?: string;
  revision?: string;
  operations: readonly EcosystemOperation[];
}

export type EcosystemResult = { status: 'ok'; data: unknown }
  | { status: 'unavailable' | 'denied' | 'conflict' | 'cancelled' | 'error'; message: string };

const identifier = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,80}$/.test(value);
const coordinate = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 100_000;
const content = (value: unknown): value is string => typeof value === 'string' && value.length <= 2000;
export const vaultPath = (value: unknown): value is string => typeof value === 'string' && value.length <= 500
  && !/[\\:\p{Cc}\p{Cf}]/u.test(value) && value.split('/').every(segment => segment.trim() === segment && !!segment && !segment.startsWith('.'));

export function decodeEcosystemRequest(value: Record<string, unknown>): EcosystemRequest | undefined {
  const { target, action, path, revision, changes } = value;
  if (target !== 'canvas' && target !== 'excalidraw') return;
  if (action !== 'status' && action !== 'open' && action !== 'read' && action !== 'create' && action !== 'patch') return;
  const writing = action === 'create' || action === 'patch';
  if ((action !== 'status' && !vaultPath(path)) || (action === 'status' && path != null)) return;
  if (action === 'patch' ? typeof revision !== 'string' || !/^[a-f0-9]{64}$/.test(revision) : revision != null) return;
  if (changes != null && (!writing || typeof changes !== 'string' || changes.length > 32_000)) return;
  let parsed: unknown = [];
  try { if (typeof changes === 'string') parsed = JSON.parse(changes); } catch { return; }
  if (!Array.isArray(parsed) || parsed.length > 50 || (action === 'patch' && !parsed.length)) return;
  const operations: EcosystemOperation[] = [];
  for (const candidate of parsed as unknown[]) {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return;
    const op = candidate as Record<string, unknown>;
    const { id, x, y, text, file, shape, from, to } = op;
    if (!identifier(id)) return;
    const keys = (...allowed: string[]) => Object.keys(op).every(key => ['action', 'id', ...allowed].includes(key));
    switch (op.action) {
      case 'add':
        if (!keys('x', 'y', 'text', 'file', 'shape') || !coordinate(x) || !coordinate(y)
          || (text !== undefined && !content(text)) || (file !== undefined && (target !== 'canvas' || !vaultPath(file) || !file.endsWith('.md') || text !== undefined))
          || (shape !== undefined && (target !== 'excalidraw' || (shape !== 'rectangle' && shape !== 'ellipse' && shape !== 'diamond')))) return;
        operations.push({ action: 'add', id, x, y, text, file, shape });
        break;
      case 'edit':
        if (!keys('text') || !content(text)) return;
        operations.push({ action: 'edit', id, text });
        break;
      case 'move':
        if (!keys('x', 'y') || !coordinate(x) || !coordinate(y)) return;
        operations.push({ action: 'move', id, x, y });
        break;
      case 'delete':
        if (!keys() || action === 'create') return;
        operations.push({ action: 'delete', id });
        break;
      case 'connect':
        if (!keys('from', 'to') || !identifier(from) || !identifier(to) || from === to) return;
        operations.push({ action: 'connect', id, from, to });
        break;
      default: return;
    }
  }
  return { target, action, path: typeof path === 'string' ? path : undefined,
    revision: typeof revision === 'string' ? revision : undefined, operations };
}
