import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';

import { createTutorRuntimeComposition } from '@/composition/TutorRuntimeComposition';
import { type GuidedObjective, guidedPlan, type GuidedResult, validHistory } from '@/core/interactive/GuidedAssessment';
import { decodeSurfaceValue } from '@/core/interactive/SurfaceProtocol';
import type { ProviderHost } from '@/core/providers/ProviderHost';
import type { VaultFileAdapter } from '@/core/storage/VaultFileAdapter';

const tmpDirs: string[] = [];

function createTempAdapter() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'st-guided-'));
  tmpDirs.push(root);
  const abs = (rel: string) => path.join(root, rel);
  return {
    exists: async (rel: string) => fs.existsSync(abs(rel)),
    read: async (rel: string) => fs.readFileSync(abs(rel), 'utf8'),
    write: async (rel: string, data: string) => {
      fs.mkdirSync(path.dirname(abs(rel)), { recursive: true });
      fs.writeFileSync(abs(rel), data, 'utf8');
    },
    mkdir: async (rel: string) => {
      fs.mkdirSync(abs(rel), { recursive: true });
    },
  } as unknown as VaultFileAdapter;
}

const allUnits: readonly GuidedObjective[] = [
  { id: 'm0-a', title: 'Algebra Basics', prerequisiteIds: [], mastered: false },
  { id: 'm0-done', title: 'Mastered Prereq', prerequisiteIds: [], mastered: true },
  { id: 'a', title: 'Limits', prerequisiteIds: ['m0-a'], mastered: false },
  { id: 'b', title: 'Derivatives', prerequisiteIds: ['m0-done', 'a'], mastered: false },
];
const moduleUnit = allUnits.slice(2);
const hit: GuidedResult = { kp: 'b', assisted: false, result: 'correct', attempt: '1' };
const miss: GuidedResult = { ...hit, result: 'incorrect' };

describe('GuidedAssessment routing and Slice 4.7 review regressions', () => {
  afterEach(() => {
    while (tmpDirs.length > 0) {
      const dir = tmpDirs.pop();
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('diagnostic skips mastered prerequisites, backtracks cross-module, and returns to anchor after prereqs pass', () => {
    // 1. Anchor b fails -> skips m0-done (mastered), routes to a
    expect(guidedPlan('diagnostic', moduleUnit, 'b', [miss], allUnits).next).toBe('a');
    // 2. Prereq a also fails -> routes cross-module to m0-a!
    expect(guidedPlan('diagnostic', moduleUnit, 'b', [miss, { ...miss, kp: 'a', attempt: '2' }], allUnits).next).toBe('m0-a');
    // 3. If a passes directly -> returns to anchor b to re-verify!
    expect(guidedPlan('diagnostic', moduleUnit, 'b', [miss, { ...hit, kp: 'a', attempt: '2' }], allUnits).next).toBe('b');
    // 4. Anchor passes -> diagnostic completes
    expect(guidedPlan('diagnostic', moduleUnit, 'b', [hit], allUnits).next).toBe('');
  });

  it('pretest records baseline gaps with objective titles without skipping untested objectives', () => {
    const res = guidedPlan('pretest', moduleUnit, 'b', [miss], allUnits);
    expect(res.next).toBe('a');
    expect(res.summary).toContain('Derivatives');
  });

  it('retrieval_practice requires 2 consecutive independent passes scoped to anchor', () => {
    const helped = { ...hit, assisted: true, attempt: '2' };
    const otherKp = { ...hit, kp: 'a', attempt: 'other' };
    expect(guidedPlan('retrieval_practice', moduleUnit, 'b', [hit, helped, hit]).next).toBe('b');
    expect(guidedPlan('retrieval_practice', moduleUnit, 'b', [otherKp, hit]).next).toBe('b');
    expect(guidedPlan('retrieval_practice', moduleUnit, 'b', [hit, { ...hit, attempt: '2' }]).next).toBe('');
  });

  it('module_test defers feedback until all objectives are graded and outputs per-KP breakdown', () => {
    const mid = guidedPlan('module_test', moduleUnit, 'b', [hit]);
    expect(mid.next).toBe('a');
    expect(mid.deferFeedback).toBe(true);

    const done = guidedPlan('module_test', moduleUnit, 'b', [hit, { ...miss, kp: 'a', attempt: '2' }]);
    expect(done.next).toBe('');
    expect(done.deferFeedback).toBe(false);
    expect(done.summary).toContain('1/2');
    expect(done.summary).toContain('Limits: REVIEW');
    expect(done.summary).toContain('Derivatives: PASS');
    expect(done.breakdown).toHaveLength(2);
  });

  it('rejects invalid modes and malformed attempts', () => {
    const quiz = { kind: 'quiz', version: 1, id: 'q' };
    expect(decodeSurfaceValue({ ...quiz, mode: 'module_test' })).toBeTruthy();
    expect(decodeSurfaceValue({ ...quiz, mode: 'other' })).toBeNull();
    expect(validHistory([{ ...hit, assisted: 0 }])).toBe(false);
  });

  it('P0 regressions: pretest does not pollute MasteryEngine/Ledger/SRS, and assisted answers never inflate qualitative mastery', async () => {
    const adapter = createTempAdapter();
    const comp = await createTutorRuntimeComposition({
      storage: { getAdapter: () => adapter },
      providerHost: { getSettings: () => ({}), getVaultPath: () => '/tmp/vault' } as unknown as ProviderHost,
      tutorModelExecutor: async ({ systemPrompt }) => {
        if (systemPrompt.includes('Generate one assessment question')) {
          return JSON.stringify({
            kind: 'short',
            prompt: 'Explain conservation of energy.',
            referenceAnswer: 'energy is conserved',
          });
        }
        return JSON.stringify({
          modules: [{
            id: 'm1',
            title: 'Physics',
            order: 1,
            objectives: [{
              id: 'kp-qual',
              title: 'Energy Conservation',
              description: 'Explain conservation of energy conceptually',
              knowledgeType: 'CONCEPT',
              prerequisites: [],
              sourceIds: [],
            }],
          }],
        });
      },
    });
    const lm = comp.services.learningManagement!;
    const draft = await lm.createCurriculumDraft({
      goal: { id: 'phys', title: 'Physics', description: 'Energy', teachingStrategy: 'teach_first' },
      sources: [],
    });
    const topic = await lm.commitCurriculumDraft(draft.draftId, draft.stateDigest);
    const kpId = topic.modules[0].objectives[0].id;
    const ac = new AbortController();

    // 1. Pre-assessment (`baselineOnly: true`) grades answer but leaves AssessmentLedger, Mastery, and SRS completely untouched!
    const pretestCard = await lm.generateSurfaceQuestion!(topic.id, kpId, ac.signal);
    const pretestVerdict = await lm.submitSurfaceQuestion!(pretestCard, 'energy is conserved', 0, ac.signal, { baselineOnly: true });
    expect(pretestVerdict.finalResult).toBe('correct');
    expect(pretestVerdict.mastery).toBeNull();
    expect(lm.evaluateTopicMastery(topic.id)[0].eligibleAttempts).toBe(0);
    expect(lm.evaluateTopicMastery(topic.id)[0].qualitativePassed).toBe(false);
    expect(lm.evaluateTopicMastery(topic.id)[0].mastered).toBe(false);
    expect(lm.listAdaptiveReviewQueue(topic.id)).toHaveLength(0);

    // 2. Assisted correct answer (`hintsUsed: 1`) on qualitative KP must NOT mark mastered or schedule SRS!
    const assistedCard = await lm.generateSurfaceQuestion!(topic.id, kpId, ac.signal);
    await lm.submitSurfaceQuestion!(assistedCard, 'energy is conserved', 1, ac.signal);
    expect(lm.evaluateTopicMastery(topic.id)[0].eligibleAttempts).toBe(0);
    expect(lm.evaluateTopicMastery(topic.id)[0].qualitativePassed).toBe(false);
    expect(lm.evaluateTopicMastery(topic.id)[0].mastered).toBe(false);
    expect(lm.listAdaptiveReviewQueue(topic.id)).toHaveLength(0);

    // 3. Independent correct answer (`hintsUsed: 0`) marks mastered and schedules Adaptive SRS!
    const indepCard = await lm.generateSurfaceQuestion!(topic.id, kpId, ac.signal);
    await lm.submitSurfaceQuestion!(indepCard, 'energy is conserved', 0, ac.signal);
    expect(lm.evaluateTopicMastery(topic.id)[0].mastered).toBe(true);
    expect(lm.listAdaptiveReviewQueue(topic.id)).toHaveLength(1);
  });
});
