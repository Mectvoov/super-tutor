/**
 * Pure Markdown parser & formatter compatible with `st3v3nmw/obsidian-spaced-repetition` (MIT).
 *
 * Supported card formats:
 * - Single-line: `Question::Answer`
 * - Single-line reversed: `Question:::Answer`
 * - Multi-line: `Question\n?\nAnswer` (and reversed `??`)
 * - Cloze: `Text with ==cloze== deletion`
 *
 * Scheduling comments (`<!--SR:!YYYY-MM-DD,interval,ease-->`) are parsed READ-ONLY.
 * Super Tutor NEVER writes or mutates `<!--SR:...-->` scheduling comments so each card
 * has a single authoritative scheduler.
 */

export type SrCardFormat = 'single_line' | 'single_line_reversed' | 'multiline' | 'multiline_reversed' | 'cloze';

export interface SrScheduleTuple {
  readonly dueDate: string; // YYYY-MM-DD
  readonly intervalDays: number;
  readonly ease: number;
}

export interface ParsedSrCard {
  readonly format: SrCardFormat;
  readonly front: string;
  readonly back: string;
  readonly rawText: string;
  readonly lineStart: number;
  readonly lineEnd: number;
  readonly schedules: readonly SrScheduleTuple[];
}

export interface SrFlashcardDraft {
  readonly format: SrCardFormat;
  readonly front: string;
  readonly back?: string;
  readonly sourceRef?: string;
}

const SR_COMMENT_REGEX = /<!--SR:((?:!\d{4}-\d{2}-\d{2},\d+,\d+)+)-->/g;
const SR_TUPLE_REGEX = /!(\d{4}-\d{2}-\d{2}),(\d+),(\d+)/g;

/** Read-only parser for `<!--SR:!YYYY-MM-DD,interval,ease-->` scheduling tuples. */
export function parseSrScheduleComments(text: string): readonly SrScheduleTuple[] {
  const tuples: SrScheduleTuple[] = [];
  SR_COMMENT_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SR_COMMENT_REGEX.exec(text)) !== null) {
    const inner = match[1];
    SR_TUPLE_REGEX.lastIndex = 0;
    let tMatch: RegExpExecArray | null;
    while ((tMatch = SR_TUPLE_REGEX.exec(inner)) !== null) {
      tuples.push({
        dueDate: tMatch[1],
        intervalDays: Number.parseInt(tMatch[2], 10),
        ease: Number.parseInt(tMatch[3], 10),
      });
    }
  }
  return tuples;
}

function stripSrComments(text: string): string {
  return text.replace(SR_COMMENT_REGEX, '').trim();
}

export function normalizeSrCardKey(front: string, back: string): string {
  const stripSourceRef = (s: string): string => s.replace(/\s*\(\[\[[^\]]+\]\]\)\s*$/g, '');
  const cleanFront = stripSourceRef(stripSrComments(front)).toLowerCase().replace(/\s+/g, ' ').trim();
  const cleanBack = stripSourceRef(stripSrComments(back)).toLowerCase().replace(/\s+/g, ' ').trim();
  return `${cleanFront}::${cleanBack}`;
}

/**
 * Parses existing Spaced Repetition cards from a Markdown note without modifying it.
 */
export function parseSrCardsFromMarkdown(markdown: string): readonly ParsedSrCard[] {
  const lines = markdown.split(/\r?\n/);
  const cards: ParsedSrCard[] = [];
  let inCodeBlock = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      inCodeBlock = !inCodeBlock;
      continue;
    }
    if (inCodeBlock) continue;

    // 1. Multi-line card separator `?` or `??`
    if ((line.trim() === '?' || line.trim() === '??') && i > 0 && i + 1 < lines.length) {
      const reversed = line.trim() === '??';
      let start = i - 1;
      while (start > 0 && lines[start - 1].trim() !== '' && !/^#/.test(lines[start - 1])) {
        start -= 1;
      }
      let end = i + 1;
      while (end + 1 < lines.length && lines[end + 1].trim() !== '' && !/^#/.test(lines[end + 1])) {
        end += 1;
      }
      const frontRaw = lines.slice(start, i).join('\n').trim();
      const backRaw = lines.slice(i + 1, end + 1).join('\n').trim();
      const rawText = lines.slice(start, end + 1).join('\n');
      if (frontRaw && backRaw) {
        cards.push({
          format: reversed ? 'multiline_reversed' : 'multiline',
          front: stripSrComments(frontRaw),
          back: stripSrComments(backRaw),
          rawText,
          lineStart: start + 1,
          lineEnd: end + 1,
          schedules: parseSrScheduleComments(rawText),
        });
        i = end;
        continue;
      }
    }

    // 2. Single-line reversed `:::` (must check before `::`)
    const revIdx = line.indexOf(':::');
    if (revIdx > 0) {
      const front = line.slice(0, revIdx).trim();
      const back = stripSrComments(line.slice(revIdx + 3));
      if (front && back) {
        cards.push({
          format: 'single_line_reversed',
          front,
          back,
          rawText: line,
          lineStart: i + 1,
          lineEnd: i + 1,
          schedules: parseSrScheduleComments(line),
        });
        continue;
      }
    }

    // 3. Single-line `::`
    const singleIdx = line.indexOf('::');
    if (singleIdx > 0) {
      const front = line.slice(0, singleIdx).trim();
      const back = stripSrComments(line.slice(singleIdx + 2));
      if (front && back) {
        cards.push({
          format: 'single_line',
          front,
          back,
          rawText: line,
          lineStart: i + 1,
          lineEnd: i + 1,
          schedules: parseSrScheduleComments(line),
        });
        continue;
      }
    }

    // 4. Cloze `==...==`
    if (/==[^=\n]+==/.test(line)) {
      const clean = stripSrComments(line);
      cards.push({
        format: 'cloze',
        front: clean,
        back: clean,
        rawText: line,
        lineStart: i + 1,
        lineEnd: i + 1,
        schedules: parseSrScheduleComments(line),
      });
    }
  }

  return cards;
}

/**
 * Formats a flashcard draft into standard Obsidian Spaced Repetition Markdown syntax.
 * Never emits `<!--SR:...-->` scheduling comments (Spaced Repetition owns scheduling).
 */
export function formatSrCardDraft(draft: SrFlashcardDraft): string {
  const front = draft.front.trim();
  const back = (draft.back ?? '').trim();
  const srcSuffix = draft.sourceRef?.trim() ? ` (${draft.sourceRef.trim()})` : '';
  switch (draft.format) {
    case 'single_line':
      return `${front}::${back}${srcSuffix}`;
    case 'single_line_reversed':
      return `${front}:::${back}${srcSuffix}`;
    case 'multiline':
      return `${front}\n?\n${back}${srcSuffix}`;
    case 'multiline_reversed':
      return `${front}\n??\n${back}${srcSuffix}`;
    case 'cloze': {
      const hasCloze = /==[^=\n]+==/.test(front);
      const body = hasCloze ? front : (back ? `${front}: ==${back}==` : `==${front}==`);
      return `${body}${srcSuffix}`;
    }
  }
}

export function normalizeDeckTag(deckTag: string): string {
  const clean = deckTag.trim().replace(/^#+/, '').replace(/\s+/g, '-');
  if (!clean) return '#flashcards';
  return clean.startsWith('flashcards') ? `#${clean}` : `#flashcards/${clean}`;
}

/**
 * Computes read-only deck review statistics from parsed SR cards.
 */
export function summarizeSrDeckStats(cards: readonly ParsedSrCard[], todayIso?: string): {
  readonly totalCards: number;
  readonly reviewedCards: number;
  readonly dueCards: number;
  readonly unscheduledCards: number;
} {
  const today = todayIso ?? new Date().toISOString().slice(0, 10);
  let reviewedCards = 0;
  let dueCards = 0;
  let unscheduledCards = 0;
  for (const card of cards) {
    if (card.schedules.length === 0) {
      unscheduledCards += 1;
    } else {
      reviewedCards += 1;
      if (card.schedules.some(s => s.dueDate <= today)) {
        dueCards += 1;
      }
    }
  }
  return {
    totalCards: cards.length,
    reviewedCards,
    dueCards,
    unscheduledCards,
  };
}
