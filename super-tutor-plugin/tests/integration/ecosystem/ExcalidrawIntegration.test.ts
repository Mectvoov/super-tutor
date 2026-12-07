import { type App, TFile, TFolder, type View } from 'obsidian';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { EcosystemIntegration } from '@/features/ecosystem/EcosystemIntegration';
import {
  type AutomateFactory,
  EXCALIDRAW_ID,
  ExcalidrawIntegration,
} from '@/features/ecosystem/ExcalidrawIntegration';

interface MockElement {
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

function createMockAutomateEnv(initialElements: MockElement[] = []) {
  let seq = 1;
  const viewElements: MockElement[] = initialElements.map(el => ({ ...el }));
  const staged = new Map<string, MockElement>();
  let saveResult = true;
  const destroy = vi.fn();
  const create = vi.fn(async ({ filename, foldername }: { filename: string; foldername: string }) => {
    const prefix = foldername === '/' ? '' : `${foldername}/`;
    return `${prefix}${filename}.excalidraw.md`;
  });
  const addElementsToView = vi.fn(async (_reposition: false, _save: true) => {
    if (!saveResult) return false;
    for (const el of staged.values()) {
      const idx = viewElements.findIndex(v => v.id === el.id);
      if (idx >= 0) viewElements[idx] = { ...el };
      else viewElements.push({ ...el });
    }
    staged.clear();
    return true;
  });

  const factory: AutomateFactory = {
    getAPI: vi.fn((_view?: View) => ({
      create,
      destroy,
      isExcalidrawFile: (file: TFile) => file.path.endsWith('.excalidraw.md') || file.path.endsWith('.excalidraw'),
      getViewElements: () => viewElements.map(el => ({ ...el })),
      copyViewElementsToEAforEditing: (elements: MockElement[]) => {
        for (const el of elements) staged.set(el.id, { ...el });
      },
      getElement: (id: string) => {
        const el = staged.get(id);
        if (!el) throw new Error(`Missing element ${id}`);
        return el;
      },
      addText: (x: number, y: number, text: string) => {
        const id = `ea_el_${seq++}`;
        staged.set(id, { id, type: 'text', x, y, width: 120, height: 40, text, originalText: text, rawText: text });
        return id;
      },
      connectObjects: (from: string, _fromSide: 'right', to: string, _toSide: 'left') => {
        const id = `ea_arrow_${seq++}`;
        staged.set(id, {
          id,
          type: 'arrow',
          x: 0,
          y: 0,
          width: 100,
          height: 20,
          startBinding: { elementId: from },
          endBinding: { elementId: to },
        });
        return id;
      },
      addElementsToView,
    })),
  };

  return {
    factory,
    viewElements,
    create,
    destroy,
    addElementsToView,
    setSaveResult: (ok: boolean) => { saveResult = ok; },
  };
}

function createMockApp(fileMap: Map<string, TFile | TFolder>, options: { installed?: boolean; enabled?: boolean; version?: string } = {}) {
  const openLeaves: Array<{
    view: View;
    getViewState: () => { type: string; state?: { file?: string } };
    setViewState: ReturnType<typeof vi.fn>;
  }> = [];

  const app = {
    plugins: {
      manifests: options.installed === false ? {} : { [EXCALIDRAW_ID]: { version: options.version ?? '2.29.6' } },
      enabledPlugins: new Set(options.enabled === false ? [] : [EXCALIDRAW_ID]),
    },
    vault: {
      getRoot: () => Object.assign(Object.create(TFolder.prototype) as TFolder, { path: '/' }),
      getAbstractFileByPath: (p: string) => fileMap.get(p) ?? null,
    },
    workspace: {
      getLeavesOfType: (type: string) => (type === 'excalidraw' ? openLeaves : []),
      getLeaf: () => {
        const leaf = {
          view: {} as View,
          state: { type: '', state: {} as { file?: string } },
          getViewState() { return this.state; },
          setViewState: vi.fn(async (next: { type: string; state?: { file?: string } }) => {
            leaf.state = { type: next.type, state: next.state ?? {} };
          }),
        };
        openLeaves.push(leaf);
        return leaf;
      },
      revealLeaf: vi.fn(async () => undefined),
    },
  };
  return app as unknown as App;
}

function makeFile(filePath: string): TFile {
  return Object.assign(Object.create(TFile.prototype) as TFile, { path: filePath });
}

describe('ExcalidrawIntegration & EcosystemIntegration (excalidraw)', () => {
  const win = window as Window & { ExcalidrawAutomate?: AutomateFactory };

  afterEach(() => {
    delete win.ExcalidrawAutomate;
  });

  it('creates, reads, modifies (add/connect/move/edit/delete), and saves an Excalidraw scene', async () => {
    const env = createMockAutomateEnv();
    win.ExcalidrawAutomate = env.factory;
    const file = makeFile('Diagrams/Photosynthesis.excalidraw.md');
    const app = createMockApp(new Map([['Diagrams/Photosynthesis.excalidraw.md', file]]));
    const integration = new ExcalidrawIntegration(app);
    const signal = new AbortController().signal;

    // Create
    const created = await integration.create(
      'Diagrams/Photosynthesis.excalidraw.md',
      [
        { action: 'add', id: 'sun', x: 40, y: 80, text: 'Sunlight', shape: 'ellipse' },
        { action: 'add', id: 'plant', x: 300, y: 80, text: 'Photosynthesis', shape: 'rectangle' },
        { action: 'connect', id: 'edge1', from: 'sun', to: 'plant' },
      ],
      signal,
    );
    expect(created.path).toBe('Diagrams/Photosynthesis.excalidraw.md');
    expect(env.create).toHaveBeenCalledWith({ filename: 'Photosynthesis', foldername: 'Diagrams', onNewPane: true });
    expect(env.destroy).toHaveBeenCalledTimes(1);

    // Seed view elements as saved scene, then read
    env.viewElements.push(
      { id: 'n1', type: 'text', x: 40, y: 80, width: 120, height: 40, text: 'Sunlight' },
      { id: 'n2', type: 'text', x: 300, y: 80, width: 140, height: 40, text: 'Photosynthesis' },
    );
    const read1 = await integration.read(file, signal);
    expect(read1.elements).toHaveLength(2);
    expect(read1.revision).toMatch(/^[a-f0-9]{64}$/);

    // Patch: edit text, move, add, connect, delete, and save
    const patched = await integration.patch(
      file,
      read1.revision,
      [
        { action: 'edit', id: 'n1', text: 'Solar Energy' },
        { action: 'move', id: 'n1', x: 60, y: 100 },
        { action: 'add', id: 'n3', x: 540, y: 80, text: 'Glucose', shape: 'diamond' },
        { action: 'connect', id: 'c2', from: 'n2', to: 'n3' },
        { action: 'delete', id: 'n2' },
      ],
      signal,
    );
    expect(env.addElementsToView).toHaveBeenCalledWith(false, true);
    expect(patched.revision).not.toBe(read1.revision);

    const read2 = await integration.read(file, signal);
    expect(read2.elements.find(e => e.id === 'n1')).toMatchObject({ text: 'Solar Energy', x: 60, y: 100 });
    expect(read2.elements.find(e => e.id === 'n2')).toBeUndefined();
    expect(read2.elements.some(e => e.text === 'Glucose')).toBe(true);
  });

  it('returns unavailable when ExcalidrawAutomate API is missing without prompting user', async () => {
    delete win.ExcalidrawAutomate;
    const confirm = vi.fn(async () => true);
    const app = createMockApp(new Map());
    const ecosystem = new EcosystemIntegration(app, () => 'default', confirm);
    const res = await ecosystem.invoke(
      'chat-1',
      { target: 'excalidraw', action: 'create', path: 'Test.excalidraw.md', operations: [] },
      new AbortController().signal,
    );
    expect(res.status).toBe('unavailable');
    expect(confirm).not.toHaveBeenCalled();
  });

  it('blocks writes when user denies authorization', async () => {
    const env = createMockAutomateEnv();
    win.ExcalidrawAutomate = env.factory;
    const confirm = vi.fn(async () => false);
    const app = createMockApp(new Map());
    const ecosystem = new EcosystemIntegration(app, () => 'default', confirm);
    const res = await ecosystem.invoke(
      'chat-1',
      {
        target: 'excalidraw',
        action: 'create',
        path: 'Blocked.excalidraw.md',
        operations: [{ action: 'add', id: 'a', x: 10, y: 10, text: 'Blocked' }],
      },
      new AbortController().signal,
    );
    expect(res).toMatchObject({ status: 'denied' });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(env.create).not.toHaveBeenCalled();
  });

  it('rejects stale revision conflicts and concurrent writes on the same Excalidraw file', async () => {
    const env = createMockAutomateEnv([
      { id: 'n1', type: 'text', x: 10, y: 20, width: 100, height: 40, text: 'Initial' },
    ]);
    win.ExcalidrawAutomate = env.factory;
    const file = makeFile('Conflict.excalidraw.md');
    const app = createMockApp(new Map([['Conflict.excalidraw.md', file]]));
    const confirm = vi.fn(async () => true);
    const ecosystem = new EcosystemIntegration(app, () => 'default', confirm);
    const signal = new AbortController().signal;

    // 1. Read revision, then mutate scene externally -> patch must fail with conflict
    const readRes = await ecosystem.invoke('chat-1', {
      target: 'excalidraw',
      action: 'read',
      path: 'Conflict.excalidraw.md',
      operations: [],
    }, signal);
    expect(readRes.status).toBe('ok');
    const staleRevision = (readRes as { status: 'ok'; data: { revision: string } }).data.revision;

    env.viewElements[0].text = 'Edited by learner in Excalidraw';

    const conflictRes = await ecosystem.invoke('chat-1', {
      target: 'excalidraw',
      action: 'patch',
      path: 'Conflict.excalidraw.md',
      revision: staleRevision,
      operations: [{ action: 'edit', id: 'n1', text: 'AI overwrite' }],
    }, signal);
    expect(conflictRes.status).toBe('conflict');
    expect(env.addElementsToView).not.toHaveBeenCalled();

    // 2. Concurrent write lock on the same path returns conflict immediately
    let releaseFirst!: () => void;
    const slowConfirm = vi.fn(() => new Promise<boolean>(resolve => { releaseFirst = () => resolve(false); }));
    const lockedEcosystem = new EcosystemIntegration(app, () => 'default', slowConfirm);
    const firstWrite = lockedEcosystem.invoke('chat-1', {
      target: 'excalidraw',
      action: 'patch',
      path: 'Conflict.excalidraw.md',
      revision: staleRevision,
      operations: [{ action: 'edit', id: 'n1', text: 'First' }],
    }, signal);
    const secondWrite = await lockedEcosystem.invoke('chat-2', {
      target: 'excalidraw',
      action: 'patch',
      path: 'Conflict.excalidraw.md',
      revision: staleRevision,
      operations: [{ action: 'edit', id: 'n1', text: 'Second' }],
    }, signal);
    expect(secondWrite.status).toBe('conflict');
    releaseFirst();
    await firstWrite;
  });
});
