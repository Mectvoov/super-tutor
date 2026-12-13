export const guidedModes = {
  diagnostic: 'Diagnostic — trace prerequisite gaps',
  pretest: 'Pre-assessment — baseline check (no mastery impact)',
  retrieval_practice: 'Retrieval practice — 2 consecutive independent passes',
  module_test: 'Module examination — unassisted module summary',
} as const;

export type GuidedMode = keyof typeof guidedModes;

export interface GuidedResult {
  readonly kp: string;
  readonly result: 'correct' | 'partial' | 'incorrect' | 'ungraded';
  readonly assisted: boolean;
  readonly attempt: string;
}

export interface GuidedObjective {
  readonly id: string;
  readonly title?: string;
  readonly prerequisiteIds: readonly string[];
  readonly mastered?: boolean;
}

export interface GuidedPlanOutcome {
  readonly next: string;
  readonly summary: string;
  readonly deferFeedback?: boolean;
  readonly breakdown?: readonly { readonly id: string; readonly title: string; readonly passed: boolean }[];
}

export function guidedMode(value: unknown): value is GuidedMode {
  return typeof value === 'string' && Object.hasOwn(guidedModes, value);
}

export function validHistory(value: unknown): value is GuidedResult[] {
  return Array.isArray(value) && value.length <= 256 && value.every((entry: unknown) => {
    if (!entry || typeof entry !== 'object') return false;
    const row = entry as Partial<GuidedResult>;
    return typeof row.kp === 'string' && row.kp.length <= 100 && typeof row.assisted === 'boolean'
      && typeof row.attempt === 'string' && row.attempt.length <= 150 && typeof row.result === 'string'
      && ['correct', 'partial', 'incorrect', 'ungraded'].includes(row.result);
  });
}

function labelFor(objectives: readonly GuidedObjective[], id: string): string {
  return objectives.find(item => item.id === id)?.title || id;
}

export function guidedPlan(
  mode: GuidedMode,
  moduleObjectives: readonly GuidedObjective[],
  anchor: string,
  history: readonly GuidedResult[],
  allObjectives: readonly GuidedObjective[] = moduleObjectives,
): GuidedPlanOutcome {
  const graded = history.filter(row => row.result !== 'ungraded');
  const pass = (row: GuidedResult) => row.result === 'correct' && !row.assisted;
  const byId = new Map(allObjectives.map(item => [item.id, item]));
  const start = byId.get(anchor) ?? moduleObjectives.find(item => item.id === anchor);
  if (!start) return { next: '', summary: 'Objective changed; reopen the chapter to resync.' };

  switch (mode) {
    case 'diagnostic': {
      if (graded.length === 0) {
        return { next: anchor, summary: 'Attempt the target objective independently first to check for prerequisite gaps.' };
      }
      // Latest graded result per KP
      const latestByKp = new Map<string, GuidedResult>();
      for (const row of graded) latestByKp.set(row.kp, row);

      const anchorLast = latestByKp.get(anchor);
      if (anchorLast && pass(anchorLast)) {
        return {
          next: '',
          summary: graded.length === 1
            ? `Diagnostic passed for ${labelFor(allObjectives, anchor)}.`
            : `Prerequisites verified and ${labelFor(allObjectives, anchor)} passed.`,
        };
      }

      // Depth-first search across ALL topic modules for unmastered, untested prerequisites of failed KPs
      const visited = new Set<string>();
      const findNextPrereq = (kpId: string): string | undefined => {
        if (visited.has(kpId)) return undefined;
        visited.add(kpId);
        const obj = byId.get(kpId);
        if (!obj) return undefined;
        for (const prereqId of obj.prerequisiteIds) {
          const prereq = byId.get(prereqId);
          if (!prereq || prereq.mastered) continue;
          const prereqResult = latestByKp.get(prereqId);
          if (!prereqResult) return prereqId;
          if (!pass(prereqResult)) {
            const deeper = findNextPrereq(prereqId);
            if (deeper) return deeper;
          }
        }
        return undefined;
      };

      const nextPrereq = findNextPrereq(anchor);
      if (nextPrereq) {
        return {
          next: nextPrereq,
          summary: `Tracing prerequisite: ${labelFor(allObjectives, nextPrereq)}`,
        };
      }

      // If all tested unmastered prerequisites passed, return to anchor once to re-verify
      const nonAnchorGraded = graded.filter(row => row.kp !== anchor);
      const allPrereqsPassed = nonAnchorGraded.length > 0 && nonAnchorGraded.every(pass);
      const anchorAttempts = graded.filter(row => row.kp === anchor).length;
      if (allPrereqsPassed && anchorAttempts < 2) {
        return {
          next: anchor,
          summary: `Prerequisites passed — re-checking ${labelFor(allObjectives, anchor)}.`,
        };
      }

      const failedPrereqs = [...latestByKp.entries()]
        .filter(([kp, row]) => kp !== anchor && !pass(row))
        .map(([kp]) => labelFor(allObjectives, kp));
      return {
        next: '',
        summary: failedPrereqs.length > 0
          ? `Foundational gap identified: ${failedPrereqs.join(', ')}. Review before retrying.`
          : `Recommend re-teaching ${labelFor(allObjectives, anchor)}.`,
      };
    }

    case 'pretest': {
      const latestByKp = new Map<string, GuidedResult>();
      for (const row of graded) {
        if (moduleObjectives.some(o => o.id === row.kp)) latestByKp.set(row.kp, row);
      }
      const next = moduleObjectives.find(item => !latestByKp.has(item.id));
      const gaps = moduleObjectives
        .filter(item => latestByKp.has(item.id) && !pass(latestByKp.get(item.id)!))
        .map(item => item.title || item.id);
      return {
        next: next?.id ?? '',
        summary: `Baseline ${latestByKp.size}/${moduleObjectives.length} · Gaps: ${gaps.join(', ') || 'None'}`,
      };
    }

    case 'retrieval_practice': {
      const anchorGraded = graded.filter(row => row.kp === anchor);
      const last = anchorGraded.at(-1);
      const streak = last && pass(last) ? anchorGraded.slice(-2).filter(pass).length : 0;
      return {
        next: streak >= 2 ? '' : anchor,
        summary: `Independent retrieval streak ${streak}/2${last?.assisted ? ' · Assisted answers do not count toward streak' : ''}`,
      };
    }

    case 'module_test': {
      const latestByKp = new Map<string, GuidedResult>();
      for (const row of graded) {
        if (moduleObjectives.some(o => o.id === row.kp)) latestByKp.set(row.kp, row);
      }
      const next = moduleObjectives.find(item => !latestByKp.has(item.id));
      if (next) {
        return {
          next: next.id,
          deferFeedback: true,
          summary: `Submitted ${latestByKp.size}/${moduleObjectives.length} · Results shown after full module`,
        };
      }
      const breakdown = moduleObjectives.map(item => ({
        id: item.id,
        title: item.title || item.id,
        passed: pass(latestByKp.get(item.id)!),
      }));
      const correct = breakdown.filter(b => b.passed).length;
      const details = breakdown.map(b => `${b.title}: ${b.passed ? 'PASS' : 'REVIEW'}`).join(' · ');
      return {
        next: '',
        deferFeedback: false,
        breakdown,
        summary: `Module exam ${correct}/${moduleObjectives.length} independent pass · ${details}`,
      };
    }
  }
}
