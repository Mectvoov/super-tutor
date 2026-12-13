import { describe, expect, it } from 'vitest';

import {
  buildConceptMermaid,
  buildDeepDivePrompt,
  buildErrorRemediationPrompt,
  buildInteractiveSurface,
  checkSequenceOrder,
  formatProgressDashboardSummary,
  getConceptNeighbors,
  normalizeConceptGraph,
  normalizeDeepDiveLayers,
  normalizeFlashcards,
  normalizeOutlineItems,
  normalizeTimelineSteps,
  parseErrorDiagnosisState,
  parseFlashcardProgress,
  parseIndexSet,
  recordErrorDiagnosis,
  reviewFlashcardItem,
  serializeIndexSet,
  summarizeFlashcardDeck,
} from '@/core/interactive/BookBlockBehaviors';

describe('BookBlockBehaviors — Slice 4.7 Part 2 interactive block logic', () => {
  it('Error Diagnosis: persists root-cause diagnosis, ignores malformed entries, and builds remediation prompt', () => {
    const initial = parseErrorDiagnosisState('{"bad": 123, "err_0": {"cause": "invalid"}}');
    expect(initial).toEqual({});

    const updated = recordErrorDiagnosis(initial, 'err_0', 'conceptual_gap', 'Confused chain rule with product rule', true);
    const roundTrip = parseErrorDiagnosisState(JSON.stringify(updated));
    expect(roundTrip.err_0).toEqual({
      cause: 'conceptual_gap',
      reflection: 'Confused chain rule with product rule',
      resolved: true,
    });

    const prompt = buildErrorRemediationPrompt('Chain Rule: missed inner derivative', 'conceptual_gap', 'Forgot g\'(x)');
    expect(prompt).toContain('Chain Rule');
    expect(prompt).toContain('conceptual misunderstanding');
    expect(prompt).toContain('Forgot g\'(x)');
  });

  it('Concept Graph: falls back to live LearningTopic objectives with mastery overlay, neighbor traversal, and Mermaid export', () => {
    const graph = normalizeConceptGraph({}, [
      { id: 'kp-1', title: 'Limits', description: 'Approach behavior', knowledgeType: 'CONCEPT', prerequisites: [], mastered: true, score: 0.92, eligibleAttempts: 3 },
      { id: 'kp-2', title: 'Derivatives', description: 'Rate of change', knowledgeType: 'PROCEDURE', prerequisites: ['kp-1'], mastered: false, score: 0.4, eligibleAttempts: 1 },
      { id: 'kp-3', title: 'Chain Rule', description: 'Composite derivatives', knowledgeType: 'PROCEDURE', prerequisites: ['kp-2'], mastered: false, score: 0, eligibleAttempts: 0 },
    ]);

    expect(graph.nodes).toHaveLength(3);
    expect(graph.nodes[0].mastery).toBe('mastered');
    expect(graph.nodes[1].mastery).toBe('in_progress');
    expect(graph.nodes[2].mastery).toBe('not_started');
    expect(graph.edges).toHaveLength(2);

    const neighbors = getConceptNeighbors(graph, 'kp-2');
    expect(neighbors.prerequisites.map(n => n.id)).toEqual(['kp-1']);
    expect(neighbors.unlocks.map(n => n.id)).toEqual(['kp-3']);

    const mermaid = buildConceptMermaid(graph);
    expect(mermaid).toContain('graph TD');
    expect(mermaid).toContain('Limits (Done)');
    expect(mermaid).toContain('-->');
  });

  it('Flashcards: schedules binary-doubling intervals independently and computes deck summary', () => {
    const cards = normalizeFlashcards({
      cards: [
        { id: 'c1', front: 'd/dx (sin x)', back: 'cos x', hint: 'Positive trig derivative' },
        { id: 'c2', front: 'd/dx (cos x)', back: '-sin x' },
      ],
    });
    expect(cards).toHaveLength(2);

    let progress = parseFlashcardProgress(undefined);
    progress = reviewFlashcardItem(progress, 'c1', true);
    expect(progress.c1.intervalDays).toBe(1);
    expect(progress.c1.streak).toBe(1);

    progress = reviewFlashcardItem(progress, 'c1', true);
    expect(progress.c1.intervalDays).toBe(2);
    expect(progress.c1.streak).toBe(2);

    progress = reviewFlashcardItem(progress, 'c1', true);
    expect(progress.c1.intervalDays).toBe(4);

    progress = reviewFlashcardItem(progress, 'c1', false);
    expect(progress.c1.intervalDays).toBe(1);
    expect(progress.c1.streak).toBe(0);
    expect(progress.c1.needsReview).toBe(true);

    progress = reviewFlashcardItem(progress, 'c2', true);
    const roundTrip = parseFlashcardProgress(JSON.stringify(progress));
    expect(summarizeFlashcardDeck(cards, roundTrip)).toEqual({
      total: 2,
      reviewed: 2,
      remembered: 1,
      needsReview: 1,
    });
  });

  it('Deep Dive: extracts progressive layers and builds Socratic follow-up prompt', () => {
    const layers = normalizeDeepDiveLayers('Intro', {
      derivation: 'Step A',
      answer: 'Step B',
      takeaway: 'Key Point',
    });
    expect(layers.map(l => l.title)).toEqual(['Derivation', 'Detailed Explanation', 'Key Takeaway']);
    const prompt = buildDeepDivePrompt('Taylor Series', 'Remainder term bounds error');
    expect(prompt).toContain('Taylor Series');
    expect(prompt).toContain('Socratic');
  });

  it('Timeline: tracks completed milestones and checks sequence order', () => {
    const steps = normalizeTimelineSteps({
      events: [
        { date: '1687', title: 'Principia', detail: 'Laws of motion' },
        { date: '1865', title: 'Maxwell Equations', detail: 'Electromagnetism' },
        { date: '1905', title: 'Special Relativity', detail: 'Invariance of c' },
      ],
    });
    expect(steps).toHaveLength(3);
    expect(checkSequenceOrder(steps, 0, 1)).toEqual({ correct: true, expectedLabel: 'Maxwell Equations' });
    expect(checkSequenceOrder(steps, 0, 2)).toEqual({ correct: false, expectedLabel: 'Maxwell Equations' });

    const done = parseIndexSet(serializeIndexSet(new Set([2, 0])));
    expect([...done]).toEqual([0, 2]);
  });

  it('Interactive Simulation: wraps shorthand simulation/markup into validated simulation surface', () => {
    const surface = buildInteractiveSurface('blk1', 'Pendulum Lab', '', {
      markup: '<div>Speed: {{speed}}</div>',
      simulation: {
        domain: [0, 10],
        samples: 5,
        parameters: [{ name: 'speed', label: 'Speed', min: 0, max: 10, step: 0.5, value: 2 }],
        series: [{ label: 'Distance', expression: ['mul', 'speed', 'x'] }],
      },
    });
    expect(surface?.kind).toBe('simulation');
    expect(surface?.id).toBe('sim_blk1');
  });

  it('Progress Dashboard & Outline: formats separate 3-SRS evidence summary and normalizes subsections', () => {
    const summary = formatProgressDashboardSummary({
      topicTitle: 'Calculus I',
      totalKps: 4,
      masteredKps: 2,
      masteryPct: 50,
      evidenceCount: 6,
      hintsUsed: 1,
      errorCount: 1,
      adaptiveDue: 2,
      practiceDue: 3,
      flashcardDue: 5,
      nextAction: 'teach',
      nextObjectiveTitle: 'Chain Rule',
      kpRows: [],
    });
    expect(summary).toContain('2/4 KPs mastered (50%)');
    expect(summary).toContain('Adaptive SRS: 2 · Practice SM-2: 3 · Flashcards: 5');
    expect(summary).toContain('Next: teach — Chain Rule');

    const outline = normalizeOutlineItems({ subsections: [{ title: 'Overview', body: 'Core idea' }] });
    expect(outline).toEqual([{ id: 'sub_0', title: 'Overview', body: 'Core idea' }]);
  });
});
