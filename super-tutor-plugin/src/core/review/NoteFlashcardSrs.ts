/**
 * Engine C: DeepTutor Co-Writer Notes Flashcard SRS (`deeptutor/notes/review.py` & `anki_export.py`).
 *
 * Binary doubling intervals:
 * - Remembered: `min(180, max(1, prev * 2 + 1))` -> 1, 3, 7, 15, 31, 63, 127, 180 days.
 * - Forgotten: `0` days (`+10 minutes`).
 * Kept separate from Mastery Path SRS and Practice SM-2.
 */

const MS_PER_DAY = 86_400_000;
const TEN_MINUTES_MS = 10 * 60 * 1000;
const MAX_FLASHCARD_INTERVAL_DAYS = 180;

export interface NoteFlashcardItem {
  readonly cardId: string;
  readonly notePath: string;
  readonly front: string;
  readonly back: string;
  readonly tags: readonly string[];
  readonly intervalDays: number;
  readonly rememberedCount: number;
  readonly forgottenCount: number;
  readonly lastReviewAtMs?: number;
  readonly nextReviewAtMs: number;
}

export interface NoteFlashcardHistoryEntry {
  readonly cardId: string;
  readonly notePath: string;
  readonly remembered: boolean;
  readonly nextIntervalDays: number;
  readonly timestampMs: number;
}

export function createNoteFlashcard(input: {
  readonly cardId: string;
  readonly notePath: string;
  readonly front: string;
  readonly back: string;
  readonly tags?: readonly string[];
  readonly nowMs?: number;
}): NoteFlashcardItem {
  const nowMs = input.nowMs ?? Date.now();
  return {
    cardId: input.cardId,
    notePath: input.notePath,
    front: input.front.trim(),
    back: input.back.trim(),
    tags: [...(input.tags ?? [])],
    intervalDays: 0,
    rememberedCount: 0,
    forgottenCount: 0,
    nextReviewAtMs: nowMs,
  };
}

export function scheduleNoteFlashcardReview(
  card: NoteFlashcardItem,
  remembered: boolean,
  nowMs: number = Date.now(),
): {
  readonly card: NoteFlashcardItem;
  readonly historyEntry: NoteFlashcardHistoryEntry;
} {
  const nextIntervalDays = remembered
    ? Math.min(MAX_FLASHCARD_INTERVAL_DAYS, Math.max(1, card.intervalDays * 2 + 1))
    : 0;
  const nextReviewAtMs = remembered
    ? nowMs + nextIntervalDays * MS_PER_DAY
    : nowMs + TEN_MINUTES_MS;

  const updated: NoteFlashcardItem = {
    ...card,
    intervalDays: nextIntervalDays,
    rememberedCount: card.rememberedCount + (remembered ? 1 : 0),
    forgottenCount: card.forgottenCount + (remembered ? 0 : 1),
    lastReviewAtMs: nowMs,
    nextReviewAtMs,
  };

  return {
    card: updated,
    historyEntry: {
      cardId: card.cardId,
      notePath: card.notePath,
      remembered,
      nextIntervalDays,
      timestampMs: nowMs,
    },
  };
}

function escapeAnkiField(text: string): string {
  return text.replace(/\r?\n/g, '<br>').replace(/\t/g, ' ');
}

/**
 * Exports note flashcards to Anki-compatible TSV format (`#separator:tab`, `#html:true`, `#tags column:3`).
 */
export function exportFlashcardsToAnkiTsv(cards: readonly NoteFlashcardItem[]): string {
  const header = [
    '#separator:tab',
    '#html:true',
    '#tags column:3',
  ];
  const rows = cards.map(card => {
    const tags = [...new Set([...card.tags, 'super-tutor'])].join(' ');
    return `${escapeAnkiField(card.front)}\t${escapeAnkiField(card.back)}\t${tags}`;
  });
  return [...header, ...rows].join('\n') + '\n';
}
