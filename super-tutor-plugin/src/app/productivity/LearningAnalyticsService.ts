import type { LearningEngineCoordinator } from '@/app/learning/LearningEngineCoordinator';
import type { JournalAndResearchService } from '@/app/surfaces/JournalAndResearchService';
import type { ReadingAndBooksService } from '@/app/surfaces/ReadingAndBooksService';
import type { LearningAnalyticsSnapshot } from '@/core/platform/PlatformModels';

/**
 * Phase 6.3 Real-Evidence Learning Analytics Service.
 * Computes all metrics directly from persisted LearningEngine, AssessmentLedger,
 * all 3 separate SRS engines, ReadingAndBooksService, and JournalAndResearchService.
 */
export class LearningAnalyticsService {
  constructor(
    private readonly learningEngine: LearningEngineCoordinator,
    private readonly readingAndBooks: ReadingAndBooksService,
    private readonly journalAndResearch: JournalAndResearchService,
  ) {}

  computeSnapshot(nowMs: number = Date.now()): LearningAnalyticsSnapshot {
    const topics = this.learningEngine.pathStore.listTopics();
    let totalObjectives = 0;
    let masteredObjectives = 0;
    let scoreSum = 0;
    let masteryPathDue = 0;

    for (const topic of topics) {
      const evals = this.learningEngine.evaluateTopicMastery(topic.id);
      totalObjectives += evals.length;
      for (const ev of evals) {
        if (ev.mastered) masteredObjectives += 1;
        scoreSum += ev.score;
      }
      masteryPathDue += this.learningEngine.listAdaptiveReviewQueue(topic.id, nowMs, true).length;
    }

    const evidence = this.learningEngine.ledger.listEvidence();
    const totalAttempts = evidence.length;
    const correctAttempts = evidence.filter(e => e.quality >= 0.99).length;
    const errors = this.learningEngine.ledger.listErrors();
    const errorBreakdown = {
      structural: errors.filter(e => e.category === 'structural').length,
      deviation: errors.filter(e => e.category === 'deviation').length,
      application: errors.filter(e => e.category === 'application').length,
      metacognitive: errors.filter(e => e.category === 'metacognitive').length,
    };

    const practiceStats = this.learningEngine.practiceBank.getAnalytics(nowMs);
    const allFlashcards = this.learningEngine.listNoteFlashcards(false, nowMs);
    const dueFlashcards = this.learningEngine.listNoteFlashcards(true, nowMs);
    const readingSummary = this.readingAndBooks.getReadingAnalytics();
    const journalEntries = this.journalAndResearch.listJournalEntries();

    const recentActivityByDate: Record<string, number> = {};
    for (const ev of evidence) {
      const day = new Date(ev.timestampMs).toISOString().slice(0, 10);
      recentActivityByDate[day] = (recentActivityByDate[day] ?? 0) + 1;
    }
    for (const j of journalEntries) {
      recentActivityByDate[j.date] = (recentActivityByDate[j.date] ?? 0) + 1;
    }

    return {
      generatedAt: new Date(nowMs).toISOString(),
      totalTopics: topics.length,
      totalObjectives,
      masteredObjectives,
      averageMasteryScore: totalObjectives > 0 ? Math.round((scoreSum / totalObjectives) * 1000) / 1000 : 0,
      totalAttempts,
      attemptAccuracy: totalAttempts > 0 ? Math.round((correctAttempts / totalAttempts) * 1000) / 1000 : 0,
      errorBreakdown,
      srsSummary: {
        masteryPathDue,
        practiceSm2Due: practiceStats.dueNow,
        practiceSm2TotalReviews: practiceStats.totalReviews,
        noteFlashcardsDue: dueFlashcards.length,
        noteFlashcardsTotal: allFlashcards.length,
      },
      readingSummary,
      journalEntryCount: journalEntries.length,
      recentActivityByDate,
    };
  }
}
