import { describe, expect, it, vi } from 'vitest';

import { AssessmentLedger } from '@/app/learning/AssessmentLedger';
import { SemanticJudgeService } from '@/app/learning/SemanticJudgeService';
import type { MemoryFileAdapter } from '@/app/memory/MemoryTraceStore';
import {
  checkNumericEquivalence,
  gradeDeterministically,
} from '@/core/assessment/DeterministicGrader';
import { computeContentDigestHex } from '@/core/knowledge/ScopePolicy';
import { computeMasteryScore } from '@/core/learning/MasteryEngine';

function createMemAdapter(): MemoryFileAdapter {
  const files = new Map<string, string>();
  return {
    exists: async (p) => files.has(p),
    read: async (p) => {
      const val = files.get(p);
      if (val === undefined) throw new Error(`ENOENT: ${p}`);
      return val;
    },
    write: async (p, content) => { files.set(p, content); },
    mkdir: async () => undefined,
  };
}

describe('Phase 4.4 Assessment Engine & Phase 4.5 AssessmentLedger', () => {
  it('grades choice, short, exact BigInt fractions/percentages/multi-part, and open-ended answers deterministically', () => {
    expect(checkNumericEquivalence('3/4', '0.75').equivalent).toBe(true);
    expect(checkNumericEquivalence('75%', '3/4').equivalent).toBe(true);
    expect(checkNumericEquivalence('a) 1/2; b) 25%', 'a) 0.5; b) 1/4').equivalent).toBe(true);
    expect(checkNumericEquivalence('1e3', '1,000').equivalent).toBe(true);

    const choiceHit = gradeDeterministically({
      kind: 'choice',
      referenceAnswer: 'B',
      options: [{ label: 'A', text: 'Zero' }, { label: 'B', text: 'One' }],
    }, 'One');
    expect(choiceHit.isCorrect).toBe(true);

    const blankRes = gradeDeterministically({ kind: 'short', referenceAnswer: '42' }, '');
    expect(blankRes.errorCategory).toBe('metacognitive');

    const openRes = gradeDeterministically(
      { kind: 'open', referenceAnswer: 'orthogonal eigenvectors, real eigenvalues, symmetric matrix' },
      'A symmetric matrix has real eigenvalues and orthogonal eigenvectors.',
    );
    expect(openRes.isCorrect).toBe(true);
  });

  it('runs provider-backed SemanticJudge with 0.8 confidence gate, 24h clarification chain, quote & visual hash checks, and idempotent ledger repair', async () => {
    let callIdx = 0;
    const mockJudgeProvider = vi.fn(async () => {
      callIdx += 1;
      if (callIdx === 1) {
        return 'Needs more detail. <verdict>{"result":"correct","confidence":0.65,"feedback":"Low confidence","missing":"State orthogonality"}</verdict>';
      }
      return 'Now complete! <verdict>{"result":"correct","confidence":0.92,"feedback":"Solid explanation"}</verdict>';
    });
    const judge = new SemanticJudgeService(mockJudgeProvider);

    // 1. Confidence < 0.8 downgraded to ungraded + needsClarification
    const first = await judge.judgeAnswer({
      kpId: 'kp-spectral',
      questionPrompt: 'State the spectral theorem',
      referenceAnswer: 'Real symmetric matrices are orthogonally diagonalizable',
      learnerAnswer: 'Symmetric matrices are diagonalizable',
    }, 1000);
    expect(first.verdict.final).toBe(false);
    expect(first.verdict.result).toBe('ungraded');
    expect(first.verdict.needsClarification).toBe(true);

    // 2. Follow-up within 24h chains prior answer
    const second = await judge.judgeAnswer({
      kpId: 'kp-spectral',
      questionPrompt: 'State the spectral theorem',
      referenceAnswer: 'Real symmetric matrices are orthogonally diagonalizable',
      learnerAnswer: 'with an orthogonal eigenbasis.',
    }, 2000);
    expect(second.verdict.final).toBe(true);
    expect(second.verdict.isCorrect).toBe(true);
    expect(second.chainedAnswer).toContain('Symmetric matrices are diagonalizable');
    expect(second.chainedAnswer).toContain('orthogonal eigenbasis');

    // 3. Verbatim source quote & visual pixel SHA-256 verification
    expect(judge.validateQuestionSourceQuote('Theorem: det(A) = 0 iff singular.', 'det(A) = 0')).toBe(true);
    const imgHash = await computeContentDigestHex('fake-png-bytes');
    const visualCheck = await judge.verifyVisualAssessmentInput({
      expectedImageHash: imgHash,
      actualImagePayload: 'fake-png-bytes',
      pageText: 'The answer is eigenvalue.',
      referenceAnswer: 'eigenvalue',
      hintsUsed: 0,
    });
    expect(visualCheck.keyStatus).toBe('verified');
    expect(visualCheck.answerLeakedInPageText).toBe(true);
    expect(visualCheck.effectiveHintsUsed).toBe(1);

    // 4. Idempotent AssessmentLedger, wrong-answer capture, question repair, and crash reconciliation
    const adapter = createMemAdapter();
    const ledger = new AssessmentLedger(adapter);
    const firstRec = await ledger.recordAttempt({
      attemptId: 'att-fixed-1',
      topicId: 't1',
      kpId: 'kp1',
      questionId: 'q-flawed',
      questionPrompt: 'What is 2+2?',
      userAnswer: '4',
      referenceAnswer: '5',
      result: 'incorrect',
      isCorrect: false,
      hintsUsed: 0,
      source: 'practice',
    });
    const dupRec = await ledger.recordAttempt({
      attemptId: 'att-fixed-1',
      topicId: 't1',
      kpId: 'kp1',
      questionId: 'q-flawed',
      questionPrompt: 'What is 2+2?',
      userAnswer: '4',
      referenceAnswer: '5',
      result: 'incorrect',
      isCorrect: false,
      hintsUsed: 0,
      source: 'practice',
    });
    expect(firstRec.duplicate).toBe(false);
    expect(dupRec.duplicate).toBe(true);
    expect(ledger.listQuestionBank(true)).toHaveLength(1);

    // Repair flawed question -> mastery score recomputes cleanly to 0.5 (1 correct)
    await ledger.repairQuestion({
      questionId: 'q-flawed',
      action: 'correct',
      newReferenceAnswer: '4',
      reason: 'Fixed typo in reference answer',
    });
    expect(computeMasteryScore(ledger.getMasterySamples('t1', 'kp1')).score).toBe(0.5);
    expect(ledger.listQuestionBank(true)).toHaveLength(0);

    // Crash recovery reconciles unapplied linked practice assessments
    const reconciled = await ledger.reconcileLinkedAssessments(() => undefined);
    expect(reconciled).toBe(1);
    expect(await ledger.reconcileLinkedAssessments(() => undefined)).toBe(0);
  });
});
