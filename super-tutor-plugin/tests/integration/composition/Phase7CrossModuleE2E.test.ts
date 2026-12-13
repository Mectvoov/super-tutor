import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';

import { PlatformOperationsService } from '@/app/platform/PlatformOperationsService';
import { createTutorRuntimeComposition } from '@/composition/TutorRuntimeComposition';
import { ModuleRegistry } from '@/core/modules/ModuleRegistry';
import type { ProviderHost } from '@/core/providers/ProviderHost';
import { VaultFileAdapter } from '@/core/storage/VaultFileAdapter';
import { lessonEvidence, lessonRequest } from '@/features/interactive/lessonEvidence';

const tmpDirs: string[] = [];

function createTempAdapter() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'st-phase7-e2e-'));
  tmpDirs.push(root);
  const abs = (rel: string) => path.join(root, rel);
  const adapter = {
    exists: async (rel: string) => fs.existsSync(abs(rel)),
    read: async (rel: string) => fs.readFileSync(abs(rel), 'utf8'),
    write: async (rel: string, data: string) => {
      fs.mkdirSync(path.dirname(abs(rel)), { recursive: true });
      fs.writeFileSync(abs(rel), data, 'utf8');
    },
    append: async (rel: string, data: string) => {
      fs.mkdirSync(path.dirname(abs(rel)), { recursive: true });
      fs.appendFileSync(abs(rel), data, 'utf8');
    },
    mkdir: async (rel: string) => {
      fs.mkdirSync(abs(rel), { recursive: true });
    },
    list: async (rel: string) => {
      const target = abs(rel);
      if (!fs.existsSync(target)) return { files: [], folders: [] };
      const entries = fs.readdirSync(target, { withFileTypes: true });
      return {
        files: entries.filter(e => e.isFile()).map(e => path.posix.join(rel, e.name)),
        folders: entries.filter(e => e.isDirectory()).map(e => path.posix.join(rel, e.name)),
      };
    },
    remove: async (rel: string) => {
      if (fs.existsSync(abs(rel))) fs.unlinkSync(abs(rel));
    },
  };
  return { root, adapter };
}

function createStubProviderHost(): ProviderHost {
  return {
    getSettings: () => ({}),
    getVaultPath: () => '/tmp/vault',
  } as unknown as ProviderHost;
}

describe('Phase 7.5 & 7.7 — Cross-Module End-to-End Integration & Platform Closure (G-12–G-15)', () => {
  afterEach(() => {
    while (tmpDirs.length > 0) {
      const dir = tmpDirs.pop();
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('7.7 + G-12–G-15: verifies profile isolation, module enforcement, backup secret exclusion, restore recovery, and cross-module learning flow', async () => {
    const { root, adapter } = createTempAdapter();
    const observedPaths: number[] = [];
    const createComposition = () => createTutorRuntimeComposition({
      onLearnerProfileChanged: () => { observedPaths.push(lm.listTopics().length); },
      storage: { getAdapter: () => adapter as unknown as VaultFileAdapter },
      providerHost: createStubProviderHost(),
      tutorModelExecutor: async ({ systemPrompt }) => {
        if (systemPrompt.includes('Generate one assessment question')) {
          return JSON.stringify({
            kind: 'short',
            prompt: 'What is the derivative of x^2?',
            referenceAnswer: '2x',
            sourceQuote: 'Power rule derivative of x^2 is 2x.',
            hints: ['Use the power rule.'],
          });
        }
        if (systemPrompt.includes('flashcards')) {
          return JSON.stringify([{ front: 'd/dx (x^2)', back: '2x' }]);
        }
        if (systemPrompt.includes('Break down')) {
          return JSON.stringify([{ title: 'Practice power rule', priority: 'high' }]);
        }
        return 'Power rule: d/dx(x^n) = n*x^(n-1).';
      },
    });

    const comp = await createComposition();
    const lm = comp.services.learningManagement!;
    const sm = comp.services.surfacesManagement!;
    const pm = comp.services.platformManagement!;

    const surfaceSignal = new AbortController().signal;
    const temporary = await lm.generateTemporaryQuestion!('Power rule practice', surfaceSignal);
    expect(temporary.hints).toEqual(['Use the power rule.']);
    expect(await lm.gradeTemporaryQuestion!(temporary, '2x', surfaceSignal))
      .toMatchObject({ finalResult: 'correct' });
    expect(lm.listTopics()).toHaveLength(0);

    // 1. Cross-module flow: Curriculum -> Interactive Tutor -> Answer -> Mastery + Flashcards -> Calendar + Tasks + Analytics
    const draft = await lm.createCurriculumDraft({
      goal: {
        id: 'calc-1',
        title: 'Calculus Basics',
        description: 'Derivatives and power rule',
        teachingStrategy: 'teach_first',
      },
      sources: [{ id: 'src-calc', kind: 'file', title: 'Calc.md', content: 'Power rule derivative of x^2 is 2x.', mustCover: true }],
    });
    const topic = await lm.commitCurriculumDraft(draft.draftId, draft.stateDigest);

    // Teach turn -> Practice card turn -> Answer grading
    await lm.runInteractiveTutorStep({ topicId: topic.id });
    const cardTurn = await lm.runInteractiveTutorStep({ topicId: topic.id });
    expect(cardTurn.turnEnded).toBe(true);
    expect(cardTurn.questionCard).toBeDefined();
    await lm.runInteractiveTutorStep({ topicId: topic.id, learnerMessage: '2x' });

    const objectiveId = topic.modules[0].objectives[0].id;
    const lesson = lessonRequest(topic, lm.getNextObjective(topic.id), 'Power rule derivative of x^2 is 2x.');
    expect(lesson).toContain(topic.id);
    expect(lesson).toContain('Power rule derivative');
    expect(lesson).toContain('simulation');
    expect(lesson).toContain('quiz');
    const source = comp.sourceGrounding.registerLesson({
      kind: 'markdown_paragraph', evidenceId: 'src:lesson:calc', documentKey: 'Math/Calc.md',
      kbId: 'obsidian-vault', sourcePath: 'Math/Calc.md', obsidianLinkText: 'Math/Calc.md#Power',
      excerpt: 'Power rule derivative of x^2 is 2x.', contentDigest: 'test-version',
    });
    const firstSurface = await lm.generateSurfaceQuestion!(topic.id, objectiveId, surfaceSignal, source);
    expect(firstSurface.evidence).toEqual(source);
    const secondSurface = await lm.generateSurfaceQuestion!(topic.id, objectiveId, surfaceSignal);
    expect(firstSurface.interactionId).not.toBe(secondSurface.interactionId);
    const surfaceVerdict = await lm.submitSurfaceQuestion!(firstSurface, '2x', 1, surfaceSignal);
    expect(surfaceVerdict.attemptId).toBeDefined();
    expect(comp.learningEngine.ledger.listEvidence(topic.id)).toContainEqual(expect.objectContaining({
      sourceRef: source.evidenceId, kpId: objectiveId, evidenceId: 'ev_' + surfaceVerdict.attemptId,
      material: source, questionId: firstSurface.interactionId,
    }));
    expect(secondSurface.evidence).toBeUndefined();
    expect(surfaceVerdict.mastery).not.toBeNull();
    const progress = { card: firstSurface, answer: '2x', hintsUsed: 1 };
    expect(lessonEvidence(progress, lm)).toEqual({ hintsUsed: 1 });
    const evidence = lessonEvidence({ ...progress, feedback: 'correct', attemptId: surfaceVerdict.attemptId }, lm);
    expect(evidence).toMatchObject({
      answer: '2x', prompt: firstSurface.prompt, hintsUsed: 1, assisted: true,
      mastery: surfaceVerdict.mastery?.score, action: lm.getNextObjective(topic.id).action,
    });
    expect(evidence).not.toHaveProperty('referenceAnswer');
    const duplicate = await lm.submitSurfaceQuestion!(firstSurface, '0', 0, surfaceSignal);
    expect(duplicate.attemptId).toBe(surfaceVerdict.attemptId);
    expect(duplicate.finalResult).toBe('correct');
    const secondVerdict = await lm.submitSurfaceQuestion!(secondSurface, '2x', 0, surfaceSignal);
    expect(secondVerdict.attemptId).not.toBe(surfaceVerdict.attemptId);

    // Source-linked flashcard + Calendar event + Objective-linked task
    const cards = await sm.generateFlashcardsFromSource({
      notePath: 'Math/Calc.md',
      sourceContent: 'Power rule derivative of x^2 is 2x.',
      count: 1,
    });
    expect(cards.length).toBe(1);
    await pm.createCalendarEvent({
      title: 'Calculus review session',
      startIso: new Date().toISOString(),
      endIso: new Date(Date.now() + 3600_000).toISOString(),
    });
    const task = await pm.createTask('Finish Calculus exercises');
    expect(task.status).toBe('todo');
    await pm.transitionTaskStatus(task.id, 'done');

    // Analytics reflects real attempts and flashcards
    const analytics = pm.getAnalyticsSnapshot();
    expect(analytics.totalTopics).toBe(1);
    expect(analytics.totalAttempts).toBeGreaterThanOrEqual(1);
    expect(analytics.srsSummary.noteFlashcardsTotal).toBe(1);

    // Calendar projection includes manual event + SRS queues
    const calItems = pm.getProjectedCalendar(new Date(Date.now() - 60_000).toISOString(), 'month');
    expect(calItems.some(i => i.source === 'manual' && i.title === 'Calculus review session')).toBe(true);
    expect(calItems.some(i => i.source === 'note_flashcard')).toBe(true);

    const ac = new AbortController();
    // Write learner memory preference in default profile
    await comp.services.writeMemory!({ text: 'Prefer geometric intuition first' }, ac.signal);
    const defaultMem = await comp.services.readMemory!({ slot: 'preferences' }, ac.signal);
    expect(defaultMem.content).toContain('geometric intuition');

    // 2. G-12: Real Learner Profile Isolation (switch to 'alice' -> zero leakage from 'default')
    await pm.createLearnerProfile('alice', 'Alice');
    await pm.switchLearnerProfile('alice');
    expect(observedPaths.at(-1)).toBe(0);
    expect(comp.learningEngine.ledger.listEvidence(topic.id)).toHaveLength(0);
    expect(pm.getActiveProfile().id).toBe('alice');
    expect(lm.listTopics()).toHaveLength(0);
    expect(pm.listTasks()).toHaveLength(0);
    const aliceMem = await comp.services.readMemory!({ slot: 'preferences' }, ac.signal);
    expect(aliceMem.content).not.toContain('geometric intuition');

    // Write Alice-specific task & memory, then switch back to default
    await pm.createTask('Alice-only physics task');
    await comp.services.writeMemory!({ text: 'Alice prefers concise bullet summaries' }, ac.signal);
    expect(pm.listTasks().map(t => t.title)).toEqual(['Alice-only physics task']);

    await pm.switchLearnerProfile('default');
    expect(lm.listTopics()).toHaveLength(1);
    expect(pm.listTasks().map(t => t.title)).toEqual(['Finish Calculus exercises']);

    // 3. G-13: Complete Backup & Restore with credential exclusion & path safety
    await adapter.write('.super-tutor/platform/secret-test.json', JSON.stringify({
      apiKey: 'sk-supersecretkey1234567890',
      note: 'safe metadata',
    }));
    // Personal vault file outside .super-tutor/ must never be backed up or touched
    await adapter.write('Personal/Diary.md', 'Private personal note');

    const snapshot = await pm.createBackupSnapshot();
    expect(snapshot.fileCount).toBeGreaterThanOrEqual(5);
    expect(snapshot.files['.super-tutor/platform/tasks.json']).toContain('Finish Calculus exercises');
    expect(snapshot.files['.super-tutor/profiles/alice/platform/tasks.json']).toContain('Alice-only physics task');
    expect(Object.keys(snapshot.files).every(k => k.startsWith('.super-tutor/'))).toBe(true);
    expect(Object.keys(snapshot.files)).not.toContain('Personal/Diary.md');
    expect(snapshot.files['.super-tutor/platform/secret-test.json']).not.toContain('sk-supersecretkey1234567890');
    expect(snapshot.files['.super-tutor/platform/secret-test.json']).toContain('[REDACTED]');

    // Tamper check + preview + authorized restore recovery after deletion
    const preview = await pm.previewRestore(snapshot);
    expect(preview.checksumValid).toBe(true);
    expect(preview.integrityErrors).toHaveLength(0);

    await expect(pm.applyRestore(snapshot, { authorized: false })).rejects.toThrow(/authorization/i);
    fs.rmSync(path.join(root, '.super-tutor/learning/paths.json'), { force: true });
    const restored = await pm.applyRestore(snapshot, { authorized: true });
    expect(restored.restoredCount).toBe(snapshot.fileCount);
    expect(lm.listTopics()).toHaveLength(1);

    // 4. Restart recovery: fresh composition instance recovers persisted topics & tasks
    const restarted = await createComposition();
    expect(restarted.services.learningManagement!.listTopics()).toHaveLength(1);
    const restartedPlatform = restarted.services.platformManagement!;
    expect(restartedPlatform.listTasks().map(t => t.title)).toEqual(['Finish Calculus exercises']);
    await restartedPlatform.switchLearnerProfile('alice');
    const aliceRestart = await createComposition();
    expect(aliceRestart.services.platformManagement!.getActiveProfile().id).toBe('alice');
    expect(aliceRestart.services.platformManagement!.listTasks().map(t => t.title)).toEqual(['Alice-only physics task']);
    expect((await aliceRestart.services.readMemory!({ slot: 'preferences' }, ac.signal)).content).not.toContain('geometric intuition');
    await aliceRestart.services.platformManagement!.switchLearnerProfile('default');
    expect(await adapter.read('Personal/Diary.md')).toBe('Private personal note');

    // 5. G-14: Production enforcement of module activation / deactivation
    await restarted.services.platformManagement!.setModuleEnabled('memory-l1-l3', false);
    const writeBlocked = await restarted.services.writeMemory!({ text: 'Should be blocked' }, ac.signal);
    expect(writeBlocked.status).toBe('rejected');
    // Dependent module 'learning-engine' is automatically blocked by ModuleRegistry DAG
    await expect(restarted.services.learningManagement!.runInteractiveTutorStep({
      topicId: topic.id,
    })).rejects.toThrow(/disabled/i);

    await restarted.services.platformManagement!.setModuleEnabled('memory-l1-l3', true);
    const writeAllowed = await restarted.services.writeMemory!({ text: 'Allowed after re-enable' }, ac.signal);
    expect(writeAllowed.status).toBe('written');

    const beforePromotion = lm.listTopics().length;
    const [promoted, duplicatePromotion] = await Promise.all([
      lm.promoteTemporaryQuestion!('Interactive power rule', temporary, '2x', 1, surfaceSignal),
      lm.promoteTemporaryQuestion!('Interactive power rule', temporary, '2x', 1, surfaceSignal),
    ]);
    expect(promoted.id).toBe(duplicatePromotion.id);
    expect(lm.listTopics()).toHaveLength(beforePromotion + 1);
    expect(lm.evaluateTopicMastery(promoted.id)).not.toHaveLength(0);
    const restartedPromotion = await createComposition();
    const reattempt = await restartedPromotion.services.learningManagement!.promoteTemporaryQuestion!(
      'Interactive power rule', temporary, '2x', 1, surfaceSignal,
    );
    expect(reattempt.id).toBe(promoted.id);
    const ledger = await adapter.read('.super-tutor/learning/ledger.json');
    expect(ledger.match(new RegExp(`"attemptId": "surface_${temporary.interactionId}"`, 'g'))).toHaveLength(1);

  });
});

it('refuses linked backup and restore targets without reading or writing the personal note', async () => {
  const { adapter, root } = createTempAdapter();
  const target = '.super-tutor/platform/tasks.json';
  await adapter.write(target, '[]');
  await adapter.write('Personal/Diary.md', 'personal fixture');
  const desktopAdapter = new VaultFileAdapter({
    vault: { adapter: { ...adapter, getBasePath: () => root } },
  } as unknown as ConstructorParameters<typeof VaultFileAdapter>[0]);
  const service = new PlatformOperationsService(desktopAdapter, new ModuleRegistry());
  const snapshot = await service.createBackupSnapshot([target]);
  fs.unlinkSync(path.join(root, target));
  fs.symlinkSync(path.join(root, 'Personal/Diary.md'), path.join(root, target));
  await expect(service.createBackupSnapshot([target])).rejects.toThrow(/link/i);
  await expect(service.applyRestore(snapshot, { authorized: true })).rejects.toThrow(/link/i);
  expect(await adapter.read('Personal/Diary.md')).toBe('personal fixture');
});
