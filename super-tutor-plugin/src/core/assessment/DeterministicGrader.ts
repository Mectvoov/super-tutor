import type { EvidenceRef } from '@/core/knowledge/EvidenceRef';
import type { VisualTaskType } from '@/core/learning/CurriculumModels';

export const FINAL_CONFIDENCE = 0.8;
export const PENDING_EXPLANATION_TTL_MS = 86_400_000; // 24 hours

export type QuestionKind = 'choice' | 'short' | 'open' | 'visual';
export type AssessmentVerdictResult = 'correct' | 'partial' | 'incorrect' | 'ungraded';
export type ErrorCategory = 'structural' | 'deviation' | 'application' | 'metacognitive';

export interface InteractiveQuestionCard {
  readonly interactionId: string;
  readonly topicId: string;
  readonly kpId: string;
  readonly kind: QuestionKind;
  readonly answerMode?: 'multiple' | 'blank';
  readonly hints?: readonly string[];
  readonly prompt: string;
  readonly options?: readonly { readonly label: string; readonly text: string }[];
  readonly referenceAnswer: string;
  readonly sourceQuote?: string;
  readonly evidence?: EvidenceRef;
  readonly visualTaskType?: VisualTaskType;
  readonly expectedImageHash?: string;
  readonly contractFingerprint: string;
  /** DeepTutor forced-turn-end invariant: prevents the tutor LLM from leaking answers in the same turn. */
  readonly forceTurnEnd: true;
  readonly createdAtMs: number;
}

export interface DeterministicGradeOutcome {
  readonly settled: boolean;
  readonly result: AssessmentVerdictResult;
  readonly isCorrect: boolean;
  readonly confidence: number;
  readonly ambiguous: boolean;
  readonly needsSemanticJudge: boolean;
  readonly explanation: string;
  readonly errorCategory?: ErrorCategory;
}

export interface BoundedSemanticVerdict {
  readonly result: AssessmentVerdictResult;
  readonly isCorrect: boolean;
  readonly confidence: number;
  readonly final: boolean;
  readonly needsClarification: boolean;
  readonly feedback: string;
  readonly missing?: string;
  readonly errorCategory?: ErrorCategory;
}

interface BigRational {
  readonly num: bigint;
  readonly den: bigint;
}

const ZERO = BigInt(0);
const ONE = BigInt(1);
const NEG_ONE = BigInt(-1);
const TEN = BigInt(10);
const HUNDRED = BigInt(100);
const THOUSAND = BigInt(1000);
const FIVE = BigInt(5);

function absBigInt(n: bigint): bigint {
  return n < ZERO ? -n : n;
}

function gcdBigInt(a: bigint, b: bigint): bigint {
  let x = absBigInt(a);
  let y = absBigInt(b);
  while (y !== ZERO) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x === ZERO ? ONE : x;
}

function makeRational(num: bigint, den: bigint): BigRational {
  if (den === ZERO) throw new Error('Division by zero in rational number.');
  const sign = den < ZERO ? NEG_ONE : ONE;
  const g = gcdBigInt(num, den);
  return { num: (sign * num) / g, den: (sign * den) / g };
}

function pow10BigInt(exp: number): bigint {
  let res = ONE;
  for (let i = 0; i < exp; i += 1) res *= TEN;
  return res;
}

const FIXED_UNITS = new Set(['rad', 'deg', '°', 'hz', 'khz', 'mhz', 'ghz', 'ev', 'kev', 'mev']);

/**
 * Parses an integer, decimal, scientific notation, fraction (`a/b`), percentage (`%`),
 * or currency string into an exact `BigRational`.
 */
export function parseExactRational(raw: string): {
  readonly value: BigRational;
  readonly unit?: string;
  readonly isPercent: boolean;
} | null {
  let s = raw.trim().replace(/^[≈~]\s*/, '').replace(/^[$€£¥]\s*/, '');
  if (!s) return null;

  let isPercent = false;
  if (s.endsWith('%')) {
    isPercent = true;
    s = s.slice(0, -1).trim();
  }

  // Strip trailing non-numeric unit if present
  let unit: string | undefined;
  const unitMatch = /^([+-]?[\d\s,'._/eE+-]+?)\s*([a-zA-Z°/%]+)$/.exec(s);
  if (unitMatch) {
    s = unitMatch[1].trim();
    unit = unitMatch[2].toLowerCase();
  }

  // Remove grouping separators (comma, apostrophe, spaces, underscores)
  const cleaned = s.replace(/[\s,'_]/g, '');

  // Fraction a/b
  if (cleaned.includes('/')) {
    const parts = cleaned.split('/');
    if (parts.length !== 2) return null;
    const n = parseDecimalToRational(parts[0]);
    const d = parseDecimalToRational(parts[1]);
    if (!n || !d || d.num === ZERO) return null;
    const frac = makeRational(n.num * d.den, n.den * d.num);
    return {
      value: isPercent ? makeRational(frac.num, frac.den * HUNDRED) : frac,
      unit,
      isPercent,
    };
  }

  const parsed = parseDecimalToRational(cleaned);
  if (!parsed) return null;
  return {
    value: isPercent ? makeRational(parsed.num, parsed.den * HUNDRED) : parsed,
    unit,
    isPercent,
  };
}

function parseDecimalToRational(token: string): BigRational | null {
  const match = /^([+-]?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(token);
  if (!match) return null;
  const sign = match[1] === '-' ? NEG_ONE : ONE;
  const intPart = match[2];
  const fracPart = match[3] ?? '';
  const exp = match[4] ? Number.parseInt(match[4], 10) : 0;
  if (!Number.isFinite(exp) || Math.abs(exp) > 100) return null;

  const digits = BigInt(`${intPart}${fracPart}`);
  const netExp = exp - fracPart.length;
  if (netExp >= 0) {
    return makeRational(sign * digits * pow10BigInt(netExp), ONE);
  }
  return makeRational(sign * digits, pow10BigInt(-netExp));
}

function rationalsEqual(a: BigRational, b: BigRational): boolean {
  return a.num === b.num && a.den === b.den;
}

/** Splits multi-part labeled answers like `a) 1/2; b) 75%` into label -> value maps. */
function parseMultiPart(raw: string): Map<string, string> | null {
  const parts = raw.split(/[;；\n]+/).map(s => s.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  const map = new Map<string, string>();
  for (const part of parts) {
    const m = /^([a-z0-9]+)[):.\s]+(.+)$/i.exec(part);
    if (!m) return null;
    map.set(m[1].toLowerCase(), m[2].trim());
  }
  return map;
}

export function checkNumericEquivalence(userRaw: string, refRaw: string): {
  readonly equivalent: boolean;
  readonly ambiguous: boolean;
  readonly reason?: string;
} {
  const userMulti = parseMultiPart(userRaw);
  const refMulti = parseMultiPart(refRaw);
  if (userMulti && refMulti) {
    if (userMulti.size !== refMulti.size) {
      return { equivalent: false, ambiguous: false, reason: 'Multi-part count mismatch.' };
    }
    for (const [label, refVal] of refMulti.entries()) {
      const uVal = userMulti.get(label);
      if (uVal === undefined) {
        return { equivalent: false, ambiguous: false, reason: `Missing part "${label}".` };
      }
      const sub = checkNumericEquivalence(uVal, refVal);
      if (sub.ambiguous) return sub;
      if (!sub.equivalent) return sub;
    }
    return { equivalent: true, ambiguous: false };
  }

  const u = parseExactRational(userRaw);
  const r = parseExactRational(refRaw);
  if (!u || !r) {
    return { equivalent: false, ambiguous: false };
  }

  if (u.unit && r.unit && u.unit !== r.unit) {
    if (FIXED_UNITS.has(u.unit) || FIXED_UNITS.has(r.unit)) {
      return { equivalent: false, ambiguous: false, reason: `Fixed unit mismatch (${u.unit} vs ${r.unit}).` };
    }
    return { equivalent: false, ambiguous: true, reason: `Unit difference (${u.unit} vs ${r.unit}) requires semantic judge.` };
  }

  if (rationalsEqual(u.value, r.value)) {
    return { equivalent: true, ambiguous: false };
  }

  // Allow half-away-from-zero decimal rounding match (within 0.005 when reference is decimal)
  const diffNum = absBigInt(u.value.num * r.value.den - r.value.num * u.value.den);
  const diffDen = u.value.den * r.value.den;
  if (diffNum * THOUSAND <= diffDen * FIVE) {
    return { equivalent: true, ambiguous: false };
  }

  return { equivalent: false, ambiguous: false };
}

/** Longest-common-subsequence similarity ratio approximating Python difflib.SequenceMatcher. */
export function sequenceSimilarityRatio(a: string, b: string): number {
  if (a === b) return 1;
  if (!a.length || !b.length) return 0;
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      dp[i][j] = a[i - 1] === b[j - 1]
        ? dp[i - 1][j - 1] + 1
        : Math.max(dp[i - 1][j], dp[i][j - 1]);
    }
  }
  return (2 * dp[m][n]) / (m + n);
}

export function classifyErrorCategory(
  userAnswer: string,
  hint?: ErrorCategory,
): ErrorCategory {
  if (!userAnswer.trim()) return 'metacognitive';
  return hint ?? 'application';
}

/**
 * Pre-LLM deterministic grading for `choice`, `short`, and `open` questions.
 */
export function gradeDeterministically(
  card: Pick<InteractiveQuestionCard, 'kind' | 'referenceAnswer' | 'options' | 'answerMode'>,
  userAnswer: string,
): DeterministicGradeOutcome {
  const userClean = userAnswer.trim();
  const refClean = card.referenceAnswer.trim();

  if (!userClean) {
    return {
      settled: true,
      result: 'incorrect',
      isCorrect: false,
      confidence: 1.0,
      ambiguous: false,
      needsSemanticJudge: false,
      explanation: 'No answer provided.',
      errorCategory: 'metacognitive',
    };
  }

  const uLower = userClean.toLowerCase();
  const rLower = refClean.toLowerCase();

  if (card.kind === 'choice') {
    const matchedOption = card.options?.find(
      opt => opt.label.toLowerCase() === uLower || opt.text.toLowerCase() === uLower,
    );
    const refOption = card.options?.find(
      opt => opt.label.toLowerCase() === rLower || opt.text.toLowerCase() === rLower,
    );
    const selected = new Set(uLower.split(',').map(label => label.trim()).filter(Boolean));
    const expected = new Set(rLower.split(',').map(label => label.trim()).filter(Boolean));
    const isCorrect = card.answerMode === 'multiple'
      ? Boolean(card.options && expected.size > 1 && expected.size === selected.size
        && [...expected].every(label => selected.has(label) && card.options?.some(option => option.label.toLowerCase() === label)))
      : uLower === rLower || (matchedOption !== undefined && refOption !== undefined && matchedOption.label === refOption.label);
    return {
      settled: true,
      result: isCorrect ? 'correct' : 'incorrect',
      isCorrect,
      confidence: 1.0,
      ambiguous: false,
      needsSemanticJudge: false,
      explanation: isCorrect ? 'Exact choice match.' : `Expected "${card.referenceAnswer}".`,
      ...(isCorrect ? {} : { errorCategory: 'application' }),
    };
  }

  if (card.kind === 'short') {
    if (uLower === rLower) {
      return {
        settled: true,
        result: 'correct',
        isCorrect: true,
        confidence: 1.0,
        ambiguous: false,
        needsSemanticJudge: false,
        explanation: 'Exact short-answer match.',
      };
    }

    const numCheck = checkNumericEquivalence(userClean, refClean);
    if (numCheck.ambiguous) {
      return {
        settled: false,
        result: 'ungraded',
        isCorrect: false,
        confidence: 0.5,
        ambiguous: true,
        needsSemanticJudge: true,
        explanation: numCheck.reason ?? 'Ambiguous numeric answer; escalating to semantic judge.',
      };
    }
    if (numCheck.equivalent) {
      return {
        settled: true,
        result: 'correct',
        isCorrect: true,
        confidence: 1.0,
        ambiguous: false,
        needsSemanticJudge: false,
        explanation: 'Exact rational/numeric equivalence.',
      };
    }

    // Digit-sequence mismatch guard before fuzzy match
    const uDigits = uLower.match(/\d+/g)?.join(',') ?? '';
    const rDigits = rLower.match(/\d+/g)?.join(',') ?? '';
    if (uDigits !== rDigits && (uDigits.length > 0 || rDigits.length > 0)) {
      return {
        settled: true,
        result: 'incorrect',
        isCorrect: false,
        confidence: 1.0,
        ambiguous: false,
        needsSemanticJudge: false,
        explanation: `Numeric value mismatch (expected "${card.referenceAnswer}").`,
        errorCategory: 'application',
      };
    }

    if (uLower.length <= 30 && rLower.length <= 30 && sequenceSimilarityRatio(uLower, rLower) >= 0.85) {
      return {
        settled: true,
        result: 'correct',
        isCorrect: true,
        confidence: 0.9,
        ambiguous: false,
        needsSemanticJudge: false,
        explanation: 'High-similarity short-answer match (>= 0.85).',
      };
    }

    return {
      settled: false,
      result: 'ungraded',
      isCorrect: false,
      confidence: 0.4,
      ambiguous: false,
      needsSemanticJudge: true,
      explanation: 'Short answer did not match deterministically; escalating to semantic judge.',
    };
  }

  // Open-ended deterministic keyword check (>= 0.6 hit ratio)
  const keywords = refClean
    .split(/[,;，；。\n]+/)
    .map(k => k.trim().toLowerCase())
    .filter(k => k.length >= 2);
  if (keywords.length > 0) {
    const hits = keywords.filter(k => uLower.includes(k)).length;
    const ratio = hits / keywords.length;
    if (ratio >= 0.6) {
      return {
        settled: true,
        result: 'correct',
        isCorrect: true,
        confidence: 0.85,
        ambiguous: false,
        needsSemanticJudge: false,
        explanation: `Open-ended keyword coverage ${(ratio * 100).toFixed(0)}% (>= 60%).`,
      };
    }
  }

  return {
    settled: false,
    result: 'ungraded',
    isCorrect: false,
    confidence: 0.4,
    ambiguous: false,
    needsSemanticJudge: true,
    explanation: 'Open-ended answer requires semantic assessment.',
  };
}

/**
 * Enforces DeepTutor's `FINAL_CONFIDENCE = 0.8` confidence gate:
 * any verdict with `confidence < 0.8` or `result === 'ungraded'` is downgraded to
 * non-final `ungraded` + `needsClarification: true` with zero mastery penalty.
 */
export function normalizeBoundedVerdict(raw: {
  readonly result: AssessmentVerdictResult;
  readonly confidence: number;
  readonly feedback: string;
  readonly missing?: string;
  readonly errorCategory?: ErrorCategory;
}): BoundedSemanticVerdict {
  const confidence = Math.min(1, Math.max(0, Number.isFinite(raw.confidence) ? raw.confidence : 0));
  const missing = raw.missing?.trim().slice(0, 1000) || undefined;

  if (raw.result === 'ungraded' || confidence < FINAL_CONFIDENCE) {
    return {
      result: 'ungraded',
      isCorrect: false,
      confidence,
      final: false,
      needsClarification: true,
      feedback: raw.feedback.trim() || 'Answer needs clarification before grading.',
      ...(missing ? { missing } : {}),
    };
  }

  return {
    result: raw.result,
    isCorrect: raw.result === 'correct',
    confidence,
    final: true,
    needsClarification: raw.result === 'partial',
    feedback: raw.feedback.trim(),
    ...(missing ? { missing } : {}),
    ...(raw.result === 'incorrect' ? { errorCategory: raw.errorCategory ?? 'deviation' } : {}),
  };
}
