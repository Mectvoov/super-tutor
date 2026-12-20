import { type App, Notice, TFile } from 'obsidian';

import {
  diffGraphToEcosystemOperations,
  type EcosystemSyncPlan,
  type KnowledgeGraphDocument,
  toEcosystemOperations,
  type TutorKnowledgeGraphPort,
} from '@/core/knowledge/KnowledgeGraphModels';
import type { EcosystemOperation } from '@/core/session-tools/EcosystemTool';
import { CanvasIntegration } from '@/features/ecosystem/CanvasIntegration';
import { EcosystemConflict, revisionOf } from '@/features/ecosystem/EcosystemRevision';
import { ExcalidrawIntegration, getAutomateFactory } from '@/features/ecosystem/ExcalidrawIntegration';

export interface EcosystemSyncPreview {
  readonly target: 'canvas' | 'excalidraw';
  readonly path: string;
  readonly file: TFile;
  readonly latestRevision: string;
  readonly recordedRevision?: string;
  readonly conflictDetected: boolean;
  readonly plan: EcosystemSyncPlan;
  readonly unavailableReason?: string;
}

export function defaultExportPath(doc: KnowledgeGraphDocument, target: 'canvas' | 'excalidraw'): string {
  if (doc.linkedFilePath) {
    const matchesTarget = target === 'canvas'
      ? doc.linkedFilePath.endsWith('.canvas')
      : doc.linkedFilePath.endsWith('.excalidraw.md');
    if (matchesTarget) return doc.linkedFilePath;
  }
  const safeName = doc.title.replace(/[\\/:*?"<>|]/g, '-').slice(0, 60) || doc.id;
  return target === 'canvas' ? `${safeName}.canvas` : `${safeName}.excalidraw.md`;
}

export async function openLinkedGraphFile(app: App, doc: KnowledgeGraphDocument): Promise<boolean> {
  if (!doc.linkedFilePath) return false;
  const file = app.vault.getAbstractFileByPath(doc.linkedFilePath);
  if (!(file instanceof TFile)) {
    new Notice(`Linked file not found: ${doc.linkedFilePath}`);
    return false;
  }
  if (doc.authority === 'excalidraw_linked' || file.path.endsWith('.excalidraw.md')) {
    if (getAutomateFactory()) {
      await new ExcalidrawIntegration(app).open(file);
      return true;
    }
  }
  await app.workspace.getLeaf('tab').openFile(file);
  return true;
}

export async function exportOrPreviewCanvas(
  app: App,
  kg: TutorKnowledgeGraphPort,
  doc: KnowledgeGraphDocument,
): Promise<{ readonly createdPath?: string; readonly preview?: EcosystemSyncPreview }> {
  const path = defaultExportPath(doc, 'canvas');
  const existing = app.vault.getAbstractFileByPath(path);
  const canvas = new CanvasIntegration(app);
  if (existing instanceof TFile) {
    const { scene, revision } = await canvas.read(existing);
    const nodes = (scene.nodes ?? []).map(n => ({
      id: n.id,
      type: n.type,
      text: typeof n.text === 'string' ? n.text : undefined,
      file: typeof n.file === 'string' ? n.file : undefined,
      x: typeof n.x === 'number' ? n.x : 0,
      y: typeof n.y === 'number' ? n.y : 0,
    }));
    const edges = (scene.edges ?? []).map(e => ({ id: e.id, from: e.fromNode, to: e.toNode }));
    const plan = diffGraphToEcosystemOperations(doc, { nodes, edges }, 'canvas');
    const conflictDetected = Boolean(doc.linkedFileRevision && doc.linkedFileRevision !== revision);
    return {
      preview: {
        target: 'canvas',
        path: existing.path,
        file: existing,
        latestRevision: revision,
        recordedRevision: doc.linkedFileRevision,
        conflictDetected,
        plan,
      },
    };
  }
  const ops = toEcosystemOperations(doc, 'canvas');
  const created = await canvas.create(path, ops);
  const raw = await app.vault.read(created);
  await kg.recordLinkedExport(doc.id, 'canvas_linked', created.path, revisionOf(raw));
  new Notice(`Exported Knowledge Graph to ${created.path}`);
  return { createdPath: created.path };
}

export async function applyCanvasSyncPreview(
  app: App,
  kg: TutorKnowledgeGraphPort,
  doc: KnowledgeGraphDocument,
  preview: EcosystemSyncPreview,
  signal: AbortSignal,
): Promise<string> {
  if (preview.plan.operations.length === 0) {
    await kg.recordLinkedExport(doc.id, 'canvas_linked', preview.path, preview.latestRevision);
    return preview.latestRevision;
  }
  const canvas = new CanvasIntegration(app);
  const newRev = await canvas.patch(
    preview.file,
    preview.latestRevision,
    preview.plan.operations,
    signal,
    () => !signal.aborted,
  );
  await kg.recordLinkedExport(doc.id, 'canvas_linked', preview.path, newRev);
  new Notice(`Patched Obsidian Canvas: ${preview.path}`);
  return newRev;
}

export async function exportOrPreviewExcalidraw(
  app: App,
  kg: TutorKnowledgeGraphPort,
  doc: KnowledgeGraphDocument,
  signal: AbortSignal,
): Promise<{ readonly createdPath?: string; readonly preview?: EcosystemSyncPreview; readonly unavailableReason?: string }> {
  if (!getAutomateFactory()) {
    return {
      unavailableReason: 'Obsidian Excalidraw plugin (ExcalidrawAutomate) is not installed or enabled. Use Canvas export or enable Excalidraw manually — Super Tutor never installs plugins automatically.',
    };
  }
  const path = defaultExportPath(doc, 'excalidraw');
  const existing = app.vault.getAbstractFileByPath(path);
  const excalidraw = new ExcalidrawIntegration(app);
  if (existing instanceof TFile) {
    const read = await excalidraw.read(existing, signal);
    if (read.truncated) {
      return {
        unavailableReason: 'This Excalidraw scene has over 200 elements; incremental sync is refused to avoid truncating or duplicating elements. Open the drawing directly or export a smaller graph.',
      };
    }
    const storedMap = doc.linkedElementMap ?? {};
    const nodeIdToElId = new Map<string, string>();
    const elToGraphId = new Map<string, string>();
    for (const [graphId, elId] of Object.entries(storedMap)) {
      nodeIdToElId.set(graphId, elId);
      elToGraphId.set(elId, graphId);
    }
    const nodes = read.elements
      .filter(el => el.type === 'text')
      .map(el => ({
        id: elToGraphId.get(el.id) ?? el.id,
        type: el.type,
        text: el.text,
        x: el.x,
        y: el.y,
      }));
    const edges = read.elements
      .filter(el => el.type === 'arrow' && el.from && el.to)
      .map(el => ({
        id: elToGraphId.get(el.id) ?? el.id,
        from: elToGraphId.get(el.from!) ?? el.from,
        to: elToGraphId.get(el.to!) ?? el.to,
      }));
    const plan = diffGraphToEcosystemOperations(doc, { nodes, edges }, 'excalidraw');
    const addedNodeIds = new Set(plan.operations.filter(op => op.action === 'add').map(op => op.id));
    const existingEdgePairs = new Set(edges.map(e => `${e.from}->${e.to}`));
    const safeOps: EcosystemOperation[] = [];
    for (const op of plan.operations) {
      if (op.action === 'add') {
        safeOps.push(op);
      } else if (op.action === 'move' || op.action === 'edit') {
        const mappedElId = nodeIdToElId.get(op.id);
        if (mappedElId && read.elements.some(el => el.id === mappedElId)) {
          safeOps.push({ ...op, id: mappedElId });
        }
      } else if (op.action === 'connect') {
        if (existingEdgePairs.has(`${op.from}->${op.to}`)) continue;
        const fromId = nodeIdToElId.get(op.from) ?? (addedNodeIds.has(op.from) ? op.from : undefined);
        const toId = nodeIdToElId.get(op.to) ?? (addedNodeIds.has(op.to) ? op.to : undefined);
        if (!fromId || !toId) continue;
        safeOps.push({ ...op, from: fromId, to: toId });
      }
    }
    const conflictDetected = Boolean(doc.linkedFileRevision && doc.linkedFileRevision !== read.revision);
    return {
      preview: {
        target: 'excalidraw',
        path: existing.path,
        file: existing,
        latestRevision: read.revision,
        recordedRevision: doc.linkedFileRevision,
        conflictDetected,
        plan: {
          ...plan,
          operations: safeOps,
          summary: `${safeOps.length} incremental operation(s) queued${plan.externalElementIds.length ? ` (preserving ${plan.externalElementIds.length} external drawing elements)` : ''}`,
        },
      },
    };
  }
  const ops = toEcosystemOperations(doc, 'excalidraw');
  const created = await excalidraw.create(path, ops, signal);
  const createdFile = app.vault.getAbstractFileByPath(created.path);
  let rev: string | undefined;
  if (createdFile instanceof TFile) {
    try {
      rev = (await excalidraw.read(createdFile, signal)).revision;
    } catch {
      rev = revisionOf(await app.vault.read(createdFile));
    }
  }
  await kg.recordLinkedExport(doc.id, 'excalidraw_linked', created.path, rev, created.ids);
  new Notice(`Exported Knowledge Graph to Excalidraw: ${created.path}`);
  return { createdPath: created.path };
}

export async function applyExcalidrawSyncPreview(
  app: App,
  kg: TutorKnowledgeGraphPort,
  doc: KnowledgeGraphDocument,
  preview: EcosystemSyncPreview,
  signal: AbortSignal,
): Promise<string> {
  if (preview.plan.operations.length === 0) {
    await kg.recordLinkedExport(doc.id, 'excalidraw_linked', preview.path, preview.latestRevision, doc.linkedElementMap);
    return preview.latestRevision;
  }
  const excalidraw = new ExcalidrawIntegration(app);
  const result = await excalidraw.patch(preview.file, preview.latestRevision, preview.plan.operations, signal);
  const mergedMap = { ...(doc.linkedElementMap ?? {}), ...result.ids };
  await kg.recordLinkedExport(doc.id, 'excalidraw_linked', preview.path, result.revision, mergedMap);
  new Notice(`Patched Excalidraw drawing: ${preview.path}`);
  return result.revision;
}

export { EcosystemConflict };
