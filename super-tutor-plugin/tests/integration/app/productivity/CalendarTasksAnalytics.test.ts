import { describe, expect, it, vi } from 'vitest';

import { CalendarAndTaskService } from '@/app/productivity/CalendarAndTaskService';
import { LearningAnalyticsService } from '@/app/productivity/LearningAnalyticsService';
import { createTutorRuntimeComposition } from '@/composition/TutorRuntimeComposition';
import type { SharedAppStorage } from '@/core/bootstrap/storage';

function createMemStorage(): Pick<SharedAppStorage, 'getAdapter'> {
  const files = new Map<string, string>();
  const adapter = {
    exists: async (p: string) => files.has(p),
    read: async (p: string) => {
      const v = files.get(p);
      if (v === undefined) throw new Error(`ENOENT: ${p}`);
      return v;
    },
    write: async (p: string, c: string) => { files.set(p, c); },
    mkdir: async () => undefined,
    remove: async (p: string) => { files.delete(p); },
    list: async () => ({ files: [], folders: [] }),
  };
  return { getAdapter: () => adapter as unknown as ReturnType<SharedAppStorage['getAdapter']> };
}

describe('Phase 6.1-6.3 Calendar, Task Board, and Real-Evidence Learning Analytics', () => {
  it('projects all 3 separate SRS engines + recurring events + tasks into calendar, round-trips ICS, tracks Kanban history, and computes real analytics', async () => {
    const storage = createMemStorage();
    const providerHost = { settings: {} } as unknown as Parameters<typeof createTutorRuntimeComposition>[0]['providerHost'];
    const executor = vi.fn(async () => '["Review definition", "Solve 3 exercises"]');
    const comp = await createTutorRuntimeComposition({ storage, providerHost, tutorModelExecutor: executor });

    const baseMs = Date.parse('2026-12-06T00:00:00.000Z');
    // Seed learning data across all 3 SRS engines + reading + journal
    const draft = await comp.learningEngine.createCurriculumDraft({
      goal: { id: 't-cal', title: 'Topology', description: 'Open sets', teachingStrategy: 'teach_first' },
      sources: [{ id: 's1', kind: 'notebook', title: 'Open Sets', content: '# Open Sets\nDefinition', mustCover: true }],
    });
    await comp.learningEngine.commitCurriculumDraft(draft.draftId, draft.stateDigest);
    const card = await comp.learningEngine.presentQuestionCard({
      topicId: 't-cal',
      kpId: 'kp-1-1',
      kind: 'short',
      prompt: 'How many empty sets exist?',
      referenceAnswer: '1',
      nowMs: baseMs,
    });
    await comp.learningEngine.submitQuestionAnswer({
      topicId: 't-cal',
      interactionId: card.interactionId,
      userAnswer: '0',
      nowMs: baseMs + 1000,
    });
    await comp.learningEngine.addNoteFlashcard({
      cardId: 'fc-cal',
      notePath: 'Math/Topology.md',
      front: 'Open set axiom',
      back: 'Arbitrary unions are open',
      nowMs: baseMs + 3600_000,
    });
    await comp.readingAndBooks.upsertReadingSession({
      id: 'r1',
      title: 'Munkres Ch.2',
      mediaKind: 'pdf',
      sourcePath: 'Books/Munkres.pdf',
      progressPercent: 100,
      lastLocation: 'page:120',
      addedMinutes: 40,
    });
    await comp.journalAndResearch.recordJournalEntry({
      title: 'Topology reflection',
      activitySummary: 'Studied open sets',
      reflection: 'Basis definition makes sense.',
    });

    const calTask = new CalendarAndTaskService(storage.getAdapter(), comp.learningEngine, executor);
    await calTask.upsertEvent({
      title: 'Daily Study Block',
      startIso: '2026-12-06T09:00:00.000Z',
      endIso: '2026-12-06T10:00:00.000Z',
      allDay: false,
      recurrence: 'daily',
      recurrenceCount: 3,
    });

    const task = await calTask.createTask({
      title: 'Prove basis lemma',
      dueIso: '2026-12-07T12:00:00.000Z',
      linkedTopicId: 't-cal',
      linkedKpId: 'kp-1-1',
    });
    const moved = await calTask.transitionTaskStatus(task.id, 'in_progress', 'Started proof');
    expect(moved.history).toHaveLength(1);

    const projected = calTask.getProjectedCalendar('2026-12-06T00:00:00.000Z', 'week');
    const sources = new Set(projected.map(p => p.source));
    expect(sources.has('manual')).toBe(true);
    expect(sources.has('task_deadline')).toBe(true);
    expect(sources.has('mastery_srs')).toBe(true);
    expect(sources.has('practice_sm2')).toBe(true);
    expect(sources.has('note_flashcard')).toBe(true);

    // ICS export/import round-trip
    const ics = calTask.exportToIcs();
    expect(ics).toContain('BEGIN:VCALENDAR');
    const calTask2 = new CalendarAndTaskService(storage.getAdapter());
    expect(await calTask2.importFromIcs(ics)).toBe(1);

    // Real-evidence analytics
    const analytics = new LearningAnalyticsService(comp.learningEngine, comp.readingAndBooks, comp.journalAndResearch);
    const snap = analytics.computeSnapshot(baseMs + 2 * 86_400_000);
    expect(snap.totalTopics).toBe(1);
    expect(snap.totalAttempts).toBe(1);
    expect(snap.srsSummary.practiceSm2Due).toBe(1);
    expect(snap.srsSummary.noteFlashcardsTotal).toBe(1);
    expect(snap.readingSummary.completedItems).toBe(1);
    expect(snap.journalEntryCount).toBe(1);
  });
});
