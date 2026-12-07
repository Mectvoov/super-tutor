import type { App, TFile, View } from 'obsidian';

import type { EcosystemOperation } from '@/core/session-tools/EcosystemTool';

import { EcosystemConflict, revisionOf } from './EcosystemRevision';

export const EXCALIDRAW_ID = 'obsidian-excalidraw-plugin';

interface SceneElement {
  id: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  text?: string;
  originalText?: string;
  rawText?: string;
  isDeleted?: boolean;
  startBinding?: { elementId: string } | null;
  endBinding?: { elementId: string } | null;
}

interface Automate {
  create(options: { filename: string; foldername: string; onNewPane: true }): Promise<string>;
  destroy(): void;
  isExcalidrawFile(file: TFile): boolean;
  getViewElements(): SceneElement[];
  copyViewElementsToEAforEditing(elements: SceneElement[]): void;
  getElement(id: string): SceneElement;
  addText(x: number, y: number, text: string, options?: { box?: 'box' | 'ellipse' | 'diamond' }): string;
  connectObjects(from: string, fromSide: 'right', to: string, toSide: 'left'): string;
  addElementsToView(reposition: false, save: true): Promise<boolean>;
}

export interface AutomateFactory { getAPI(view?: View): Automate }
export function getAutomateFactory(): AutomateFactory | undefined {
  const factory = (window as Window & { ExcalidrawAutomate?: AutomateFactory }).ExcalidrawAutomate;
  return typeof factory?.getAPI === 'function' ? factory : undefined;
}

function applyChanges(ea: Automate, operations: readonly EcosystemOperation[], existing: readonly SceneElement[]) {
  const known = new Map(existing.map(element => [element.id, element]));
  const ids = new Map<string, string>();
  const original = new Set(existing.map(element => element.id));
  const staged = new Set<string>();
  const get = (id: string) => {
    const actual = ids.get(id) ?? id;
    const element = known.get(actual);
    if (!element || element.isDeleted) throw new Error(`Drawing element not found: ${id}`);
    if (original.has(actual) && !staged.has(actual)) ea.copyViewElementsToEAforEditing([element]);
    staged.add(actual);
    return ea.getElement(actual);
  };
  for (const op of operations) {
    if ((op.action === 'add' || op.action === 'connect') && (ids.has(op.id) || known.has(op.id))) {
      throw new Error(`Drawing id already exists: ${op.id}`);
    }
    switch (op.action) {
      case 'add': {
        const id = ea.addText(op.x, op.y, op.text ?? ' ', { box: op.shape === 'rectangle' ? 'box' : op.shape });
        ids.set(op.id, id);
        known.set(id, ea.getElement(id));
        break;
      }
      case 'connect': {
        const from = get(op.from);
        const to = get(op.to);
        const id = ea.connectObjects(from.id, 'right', to.id, 'left');
        if (!id) throw new Error(`Cannot connect ${op.from} and ${op.to}.`);
        ids.set(op.id, id);
        known.set(id, ea.getElement(id));
        break;
      }
      case 'move': {
        const element = get(op.id);
        element.x = op.x;
        element.y = op.y;
        break;
      }
      case 'edit': {
        const element = get(op.id);
        if (element.type !== 'text') throw new Error(`Only drawing text can be edited: ${op.id}`);
        element.text = element.originalText = element.rawText = op.text;
        break;
      }
      case 'delete': {
        const element = get(op.id);
        element.isDeleted = true;
        known.delete(element.id);
        break;
      }
    }
  }
  return Object.fromEntries(ids);
}

export class ExcalidrawIntegration {
  constructor(private readonly app: App) {}

  private factory() {
    const factory = getAutomateFactory();
    if (!factory) throw new Error('Excalidraw Automate is unavailable.');
    return factory;
  }

  private async use<T>(view: View | undefined, action: (ea: Automate) => Promise<T> | T): Promise<T> {
    const ea = this.factory().getAPI(view);
    try { return await action(ea); } finally { ea.destroy(); }
  }

  async open(file: TFile) {
    if (!await this.use(undefined, ea => ea.isExcalidrawFile(file))) throw new Error('This file is not an Excalidraw drawing.');
    const existing = this.app.workspace.getLeavesOfType('excalidraw')
      .find(leaf => leaf.getViewState().state?.file === file.path);
    if (existing) return existing;
    const leaf = this.app.workspace.getLeaf('tab');
    await leaf.setViewState({ type: 'excalidraw', state: { file: file.path } });
    return leaf;
  }

  private scene(ea: Automate) {
    const scene = ea.getViewElements().filter(element => !element.isDeleted);
    return { scene, revision: revisionOf(JSON.stringify(scene)) };
  }

  async read(file: TFile, signal: AbortSignal) {
    const leaf = await this.open(file);
    signal.throwIfAborted();
    return this.use(leaf.view, ea => {
      const { scene, revision } = this.scene(ea);
      return { revision, truncated: scene.length > 200, elements: scene.slice(0, 200).map(element => ({
        id: element.id, type: element.type, x: element.x, y: element.y, width: element.width, height: element.height,
        text: element.text?.slice(0, 1000), from: element.startBinding?.elementId, to: element.endBinding?.elementId,
      })) };
    });
  }

  async create(path: string, operations: readonly EcosystemOperation[], signal: AbortSignal) {
    const separator = path.lastIndexOf('/');
    const filename = path.slice(separator + 1).replace(/(?:\.excalidraw)?\.md$/, '');
    const foldername = separator === -1 ? '/' : path.slice(0, separator);
    return this.use(undefined, async ea => {
      const ids = applyChanges(ea, operations, []);
      signal.throwIfAborted();
      const created = await ea.create({ filename, foldername, onNewPane: true });
      if (!created) throw new Error('Excalidraw did not return a saved drawing path.');
      return { path: created, ids };
    });
  }

  async patch(file: TFile, expected: string, operations: readonly EcosystemOperation[], signal: AbortSignal) {
    const leaf = await this.open(file);
    return this.use(leaf.view, async ea => {
      const { scene, revision } = this.scene(ea);
      if (revision !== expected) throw new EcosystemConflict('Drawing changed. Read the latest scene and retry.');
      const ids = applyChanges(ea, operations, scene);
      signal.throwIfAborted();
      if (!await ea.addElementsToView(false, true)) throw new Error('Excalidraw could not save the scene.');
      return { path: file.path, ids, revision: this.scene(ea).revision };
    });
  }
}
