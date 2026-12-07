import { type App, TFile } from 'obsidian';

import type { EcosystemOperation } from '@/core/session-tools/EcosystemTool';

import { EcosystemConflict, revisionOf } from './EcosystemRevision';

interface CanvasNode extends Record<string, unknown> { id: string; type: string }
interface CanvasEdge extends Record<string, unknown> { id: string; fromNode: string; toNode: string }
interface CanvasData extends Record<string, unknown> { nodes?: readonly CanvasNode[]; edges?: readonly CanvasEdge[] }

export function patchCanvas(data: CanvasData, operations: readonly EcosystemOperation[], noteExists: (path: string) => boolean): CanvasData {
  const nodes = new Map((data.nodes ?? []).map(node => [node.id, node]));
  const edges = new Map((data.edges ?? []).map(edge => [edge.id, edge]));
  for (const op of operations) {
    const node = nodes.get(op.id);
    switch (op.action) {
      case 'add':
        if (node || edges.has(op.id)) throw new Error(`Canvas id already exists: ${op.id}`);
        if (op.file && !noteExists(op.file)) throw new Error(`Markdown note does not exist: ${op.file}`);
        nodes.set(op.id, { id: op.id, x: op.x, y: op.y, width: 240, height: 120,
          ...(op.file ? { type: 'file', file: op.file } : { type: 'text', text: op.text ?? '' }) });
        break;
      case 'edit':
        if (node?.type !== 'text') throw new Error(`Only Canvas text nodes can be edited: ${op.id}`);
        nodes.set(op.id, { ...node, text: op.text });
        break;
      case 'move':
        if (!node) throw new Error(`Canvas node not found: ${op.id}`);
        nodes.set(op.id, { ...node, x: op.x, y: op.y });
        break;
      case 'delete':
        if (node) {
          nodes.delete(op.id);
          for (const [id, edge] of edges) if (edge.fromNode === op.id || edge.toNode === op.id) edges.delete(id);
        } else if (!edges.delete(op.id)) throw new Error(`Canvas id not found: ${op.id}`);
        break;
      case 'connect':
        if (node || edges.has(op.id) || !nodes.has(op.from) || !nodes.has(op.to)) throw new Error(`Invalid Canvas edge: ${op.id}`);
        edges.set(op.id, { id: op.id, fromNode: op.from, fromSide: 'right', toNode: op.to, toSide: 'left' });
        break;
    }
  }
  return { ...data, nodes: [...nodes.values()], edges: [...edges.values()] };
}

const isArray = (value: unknown): boolean => Array.isArray(value);

function decodeCanvas(raw: string): CanvasData {
  const value = JSON.parse(raw) as CanvasData | null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid JSON Canvas scene.');
  const nodes = value.nodes ?? [];
  const edges = value.edges ?? [];
  if (!isArray(nodes) || !isArray(edges)
    || nodes.some(node => !node || typeof node.id !== 'string' || typeof node.type !== 'string')
    || edges.some(edge => !edge || typeof edge.id !== 'string' || typeof edge.fromNode !== 'string' || typeof edge.toNode !== 'string')) {
    throw new Error('The file does not contain a valid JSON Canvas scene.');
  }
  const ids = [...nodes.map(node => node.id), ...edges.map(edge => edge.id)];
  if (new Set(ids).size !== ids.length) throw new Error('The Canvas contains duplicate element ids.');
  return value;
}

export class CanvasIntegration {
  constructor(private readonly app: App) {}

  private noteExists = (path: string) => this.app.vault.getAbstractFileByPath(path) instanceof TFile;

  async read(file: TFile) {
    const raw = await this.app.vault.read(file);
    return { scene: decodeCanvas(raw), revision: revisionOf(raw) };
  }

  create(path: string, operations: readonly EcosystemOperation[]) {
    return this.app.vault.create(path, JSON.stringify(patchCanvas({}, operations, this.noteExists), null, 2));
  }

  async patch(file: TFile, expected: string, operations: readonly EcosystemOperation[], signal: AbortSignal, canWrite: () => boolean) {
    const result = await this.app.vault.process(file, raw => {
      signal.throwIfAborted();
      if (!canWrite() || revisionOf(raw) !== expected) {
        throw new EcosystemConflict('Canvas changed or is open for editing. Close it, read the latest revision and retry.');
      }
      return JSON.stringify(patchCanvas(decodeCanvas(raw), operations, this.noteExists), null, 2);
    });
    return revisionOf(result);
  }
}
