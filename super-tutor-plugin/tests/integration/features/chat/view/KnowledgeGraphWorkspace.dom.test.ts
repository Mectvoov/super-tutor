/** @vitest-environment jsdom */
import { within } from '@testing-library/dom';
import { type App, Modal } from 'obsidian';

import { KnowledgeGraphService } from '@/app/knowledge/KnowledgeGraphService';
import type { TutorRuntimeServices } from '@/features/chat/ChatFeatureHost';
import { LearningWorkspace, type LearningWorkspacePort } from '@/features/chat/view/LearningWorkspace';

it('shares live graph edits and selection with a book and isolates profile changes', async () => {
  const host = document.body.createDiv();
  const modal = vi.spyOn(Modal.prototype, 'open');
  const kg = new KnowledgeGraphService({ exists: async () => false, read: async () => '', write: async () => {} });
  let profile = 'A';
  const services = {
    knowledgeGraph: kg,
    platformManagement: { getActiveProfile: () => ({ id: profile }) },
    surfacesManagement: { listBooks: () => [{ id: 'b', title: 'Book', chapters: [{ title: 'Chapter', pages: [{
      title: 'Page', body: '', blocks: [{ id: 'g', title: 'Map', type: 'concept_graph', content: '',
        data: { nodes: [{ id: 'first', label: 'First' }, { id: 'second', label: 'Second' }],
          edges: [{ from: 'first', to: 'second', relation: 'related' }] } }],
    }] }] }] },
  } as unknown as TutorRuntimeServices;
  const app = { workspace: { requestSaveLayout: vi.fn(), getActiveFile: () => null },
    vault: { on: vi.fn(), off: vi.fn(), getFiles: () => [] } } as unknown as App;
  const port = { study: { load: async () => undefined, access: {
    read: async () => undefined, write: async () => {},
  } } } as unknown as LearningWorkspacePort;
  const workspace = new LearningWorkspace(app, host, services, port, () => 'session', () => undefined, {});
  onTestFinished(() => { workspace.dispose(); host.remove(); modal.mockRestore(); });
  const { materials, interactive } = workspace.shell;
  const catalog = materials.querySelector<HTMLDetailsElement>('.st-reader-menu details')!;
  catalog.open = true;
  catalog.dispatchEvent(new Event('toggle'));
  within(catalog).getByText('Book').click();
  const reader = within(interactive.querySelector<HTMLElement>('.st-reader')!);
  (await reader.findByText('Open / Create in Knowledge Graph')).click();
  const panel = interactive.querySelector<HTMLElement>('.st-kg-panel')!;
  await vi.waitFor(() => expect(panel.hidden).toBe(false));
  const [doc] = kg.listGraphs();
  expect(doc.edges).toHaveLength(1);
  const input = within(panel).getByLabelText('New node label') as HTMLInputElement;
  input.value = 'Third';
  within(panel).getByText('Add Node').click();
  await reader.findByText('Third');
  expect(kg.getGraph(doc.id)?.nodes).toHaveLength(3);
  within(interactive).getByText('Reader').click();
  reader.getByText('Second').click();
  reader.getByText('Open in Knowledge Graph').click();
  expect(panel.hidden).toBe(false);
  expect(panel.querySelector('.is-selected')?.getAttribute('aria-label')).toContain('Second');
  expect((within(panel).getByLabelText('Select knowledge graph') as HTMLSelectElement).value).toBe(doc.id);
  expect(modal).not.toHaveBeenCalled();
  workspace.suspend();
  workspace.resume();
  expect(panel.querySelector('.is-selected')).toBeNull();
  expect(reader.getByText('Second').getAttribute('aria-pressed')).toBe('false');
  const oldReader = reader.getByText('Third');
  expect(oldReader.isConnected).toBe(true);
  profile = 'B';
  workspace.refresh();
  expect(oldReader.isConnected).toBe(false);
  expect(interactive.textContent).not.toContain('Third');
  expect(panel.querySelector('.is-selected')).toBeNull();
  expect(kg.listGraphs({ profileId: 'B' })).toHaveLength(0);
});

it('supports expand/restore, back-to-chapter, multi-source generator UI, node learning tabs, edge editing, and live teaching context', async () => {
  const host = document.body.createDiv();
  const kg = new KnowledgeGraphService({ exists: async () => false, read: async () => '', write: async () => {} });
  const services = {
    knowledgeGraph: kg,
    platformManagement: { getActiveProfile: () => ({ id: 'default' }) },
    surfacesManagement: {
      listBooks: () => [{
        id: 'book-1',
        title: 'Linear Algebra Book',
        chapters: [{
          title: 'Vectors',
          pages: [{
            title: 'Span',
            body: '',
            blocks: [{
              id: 'cg-1',
              title: 'Vector Map',
              type: 'concept_graph',
              content: '',
              data: {
                nodes: [{ id: 'v1', label: 'Vector' }, { id: 'v2', label: 'Basis' }],
                edges: [{ from: 'v1', to: 'v2', relation: 'prerequisite' }],
              },
            }],
          }],
        }],
      }],
    },
    learningManagement: { listTopics: () => [], listNoteFlashcards: () => [] },
    knowledgeManagement: { listKnowledgeBases: () => [] },
  } as unknown as TutorRuntimeServices;
  const app = {
    workspace: { requestSaveLayout: vi.fn(), getActiveFile: () => null, openLinkText: vi.fn() },
    vault: { on: vi.fn(), off: vi.fn(), getFiles: () => [], getAllLoadedFiles: () => [] },
  } as unknown as App;
  const port = {
    study: { load: async () => undefined, access: { read: async () => undefined, write: async () => {}, register: (r: unknown) => r } },
    send: vi.fn(),
    dashboard: vi.fn(),
    inspect: () => ({ sources: [], errors: [], hints: 0, evidence: 0 }),
  } as unknown as LearningWorkspacePort;

  const workspace = new LearningWorkspace(app, host, services, port, () => 's1', () => undefined, {});
  onTestFinished(() => { workspace.dispose(); host.remove(); });
  const { materials, interactive } = workspace.shell;

  // Open book and jump into full graph from concept_graph block
  const catalog = materials.querySelector<HTMLDetailsElement>('.st-reader-menu details')!;
  catalog.open = true;
  catalog.dispatchEvent(new Event('toggle'));
  within(catalog).getByText('Linear Algebra Book').click();
  const reader = within(interactive.querySelector<HTMLElement>('.st-reader')!);
  (await reader.findByText('Open / Create in Knowledge Graph')).click();
  const panelEl = interactive.querySelector<HTMLElement>('.st-kg-panel')!;
  await vi.waitFor(() => expect(panelEl.hidden).toBe(false));
  const panel = within(panelEl);

  // Back-to-chapter button exists and returns to reader
  expect(panel.getByText(/Back to Vectors \/ Span/)).toBeTruthy();

  // Expand / Restore fullscreen toggle persists in shell state
  panel.getByText('Expand').click();
  expect(workspace.shell.isInteractiveExpanded()).toBe(true);
  expect((workspace.getState() as { interactiveExpanded?: boolean }).interactiveExpanded).toBe(true);
  panel.getByText('Restore Split').click();
  expect(workspace.shell.isInteractiveExpanded()).toBe(false);

  // Live teaching context reflects active graph and selected node
  const ctx = workspace.getTeachingContext();
  expect(ctx).toContain('Vector Map');
  expect(ctx).toContain('Selected Node: "Vector"');

  // Node learning tabs exist
  expect(panel.getByRole('tab', { name: 'Understand' })).toBeTruthy();
  panel.getByRole('tab', { name: 'Diagnose' }).click();
  expect(panelEl.textContent).toContain('No formal learning-path binding');
  panel.getByRole('tab', { name: 'Manage' }).click();
  expect(panelEl.textContent).toContain('Formal review (spaced repetition flashcards)');

  // Reverse relation direction cleanly on Understand tab
  panel.getByRole('tab', { name: 'Understand' }).click();
  panel.getByText('Reverse ↔').click();
  await vi.waitFor(() => {
    const [g] = kg.listGraphs();
    expect(g.edges[0].from).toBe('v2');
    expect(g.edges[0].to).toBe('v1');
  });

  // Multi-source generator opens and shows fallback warning cleanly
  panel.getByText('AI Multi-Source Generate').click();
  expect(panelEl.textContent).toContain('Multi-source AI knowledge graph generator');
  panel.getByText('Generate draft graph').click();
  await panel.findByText(/Deterministic Fallback Draft/);

  // Back to chapter switches back to reader
  panel.getByText(/Back to Vectors \/ Span/).click();
  expect(interactive.querySelector<HTMLElement>('.st-reader-host')?.hidden).toBe(false);
});
