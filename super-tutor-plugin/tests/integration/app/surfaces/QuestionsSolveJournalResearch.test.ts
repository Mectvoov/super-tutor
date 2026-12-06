import { describe, expect, it, vi } from 'vitest';

import type { MemoryFileAdapter } from '@/app/memory/MemoryTraceStore';
import { JournalAndResearchService } from '@/app/surfaces/JournalAndResearchService';
import { QuestionAndSolveService } from '@/app/surfaces/QuestionAndSolveService';
import { MultiAgentOrchestrator } from '@/core/agents/MultiAgentOrchestrator';
import { DEEP_QUESTION_TYPES } from '@/core/surfaces/SurfaceModels';

function createMemAdapter(): MemoryFileAdapter {
  const files = new Map<string, string>();
  return {
    exists: async (p) => files.has(p),
    read: async (p) => {
      const v = files.get(p);
      if (v === undefined) throw new Error(`ENOENT: ${p}`);
      return v;
    },
    write: async (p, c) => { files.set(p, c); },
    mkdir: async () => undefined,
  };
}

describe('Phase 5.5-5.8 Deep Questions/Mimic, Deep Solve, Journal, and Deep Research', () => {
  it('generates all 6 question types & exam mimics, runs Deep Solve with progressive hints, records journal, and runs/cancels multi-agent Deep Research', async () => {
    const adapter = createMemAdapter();
    const executor = vi.fn(async ({ systemPrompt }) => {
      if (systemPrompt.includes('Generate') || systemPrompt.includes('mimic')) {
        return JSON.stringify([
          { questionType: 'choice', prompt: 'Pick eigen', options: [{ label: 'A', text: '1' }, { label: 'B', text: '2' }, { label: 'C', text: '3' }, { label: 'D', text: '4' }], referenceAnswer: 'A', explanation: 'Because A.' },
          { questionType: 'coding', prompt: 'Write dot product', referenceAnswer: 'sum(a*b)', explanation: 'Loop.' },
        ]);
      }
      if (systemPrompt.includes('Solve step-by-step')) {
        return JSON.stringify({
          steps: [
            { stepNumber: 1, title: 'Setup', reasoning: 'Write det(A - lambda I) = 0', hint: 'Subtract lambda from diagonal' },
            { stepNumber: 2, title: 'Solve', reasoning: 'lambda = 2, 3', hint: 'Factor quadratic' },
          ],
          finalAnswer: 'lambda = 2, 3',
          verified: true,
        });
      }
      return 'Synthesized research findings.';
    });

    // 5.5 Deep Questions & Mimic
    const qs = new QuestionAndSolveService(adapter, executor);
    expect(qs.listQuestionTypes()).toEqual(DEEP_QUESTION_TYPES);
    expect(DEEP_QUESTION_TYPES).toHaveLength(6);

    const generated = await qs.generateQuestions({ topic: 'Eigenvalues', count: 2, questionTypes: ['choice', 'coding'] });
    expect(generated.map(q => q.questionType)).toEqual(['choice', 'coding']);

    const mimicked = await qs.mimicExamWorksheet({ worksheetTitle: 'Midterm 2025', worksheetText: '1. Find eigenvalues.' });
    expect(mimicked[0]?.mimickedFrom).toBe('Midterm 2025');

    // 5.6 Deep Solve with progressive hints & follow-up
    const solve = await qs.startSolveSession({ problem: 'Find eigenvalues of diag(2, 3)' });
    expect(solve.steps).toHaveLength(2);
    expect((await qs.revealNextHint(solve.id)).hint).toContain('diagonal');
    expect(await qs.askSolveFollowup(solve.id, 'Why diagonal?')).toBe('Synthesized research findings.');

    // 5.7 Learning Journal & 5.8 Deep Research + Cancellation
    const jr = new JournalAndResearchService(adapter, executor, new MultiAgentOrchestrator());
    const entry = await jr.recordJournalEntry({
      title: 'Linear Algebra Day 3',
      activitySummary: 'Completed 2 proofs',
      reflection: 'Geometric intuition clicked today.',
    });
    expect(jr.listJournalEntries()[0]?.id).toBe(entry.id);

    const research = await jr.runDeepResearch({ topic: 'Spectral Graph Theory' });
    expect(research.status).toBe('completed');
    expect(research.reportMarkdown).toContain('# Research Report: Spectral Graph Theory');

    const ac = new AbortController();
    ac.abort();
    const cancelled = await jr.runDeepResearch({ topic: 'Cancelled Topic', signal: ac.signal });
    expect(cancelled.status).toBe('cancelled');
  });
});
