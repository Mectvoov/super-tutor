import type { HybridRetrievalService } from '@/app/knowledge/HybridRetrievalService';
import type { LearningTopic } from '@/core/learning/CurriculumModels';
import {
  computeNextObjective,
  type LearningProgressState,
  type NextObjectiveDecision,
} from '@/core/learning/TutorPolicy';

export interface TutorGenerationInput {
  readonly systemPrompt: string;
  readonly userPrompt: string;
  readonly signal?: AbortSignal;
}

export type TutorModelExecutor = (input: TutorGenerationInput) => Promise<string>;

export interface AdaptiveTutorTurnResult {
  readonly decision: NextObjectiveDecision;
  readonly promptUsed: string;
  readonly responseText: string;
  readonly groundedSources: readonly string[];
}

/**
 * Connects `TutorPolicy.computeNextObjective()` + RAG retrieval + real AI provider execution
 * for diagnostic probing, adaptive explanations, practice, and qualitative assessment.
 */
export class AdaptiveTutorService {
  constructor(
    private readonly executor: TutorModelExecutor,
    private readonly ragService?: HybridRetrievalService,
  ) {}

  async executePolicyTurn(input: {
    readonly topic: LearningTopic;
    readonly progress: LearningProgressState;
    readonly learnerMessage?: string;
    readonly nowMs?: number;
    readonly signal?: AbortSignal;
  }): Promise<AdaptiveTutorTurnResult> {
    const decision = computeNextObjective(input.topic, input.progress, input.nowMs);

    const groundedSources: string[] = [];
    let ragContext = '';
    if (this.ragService && decision.objective) {
      const ragRes = await this.ragService.query({
        query: `${decision.objective.title} ${decision.objective.description}`,
        pipeline: 'llamaindex',
        topK: 4,
        signal: input.signal,
      });
      if (ragRes.hits.length > 0) {
        ragContext = ragRes.hits
          .map(h => `[${h.chunk.sourcePath}] ${h.chunk.text.slice(0, 240)}`)
          .join('\n');
        for (const h of ragRes.hits) {
          groundedSources.push(h.chunk.sourcePath);
        }
      }
    }

    const prefs = input.progress.teachingPreferences.preferences
      .map(p => `- ${p.text}`)
      .join('\n');

    const systemPrompt = [
      `You are Super Tutor teaching "${input.topic.goal.title}".`,
      `Policy action: ${decision.action}.`,
      decision.objective
        ? `Target objective: ${decision.objective.title} (${decision.objective.knowledgeType}) — ${decision.objective.description}`
        : 'All objectives mastered.',
      prefs ? `Learner teaching preferences:\n${prefs}` : '',
      ragContext ? `Grounded knowledge excerpts:\n${ragContext}` : '',
    ].filter(Boolean).join('\n\n');

    const userPrompt = input.learnerMessage?.trim()
      || `Proceed with "${decision.action}" for ${decision.objective?.title ?? input.topic.goal.title}.`;

    const responseText = await this.executor({
      systemPrompt,
      userPrompt,
      signal: input.signal,
    });

    return {
      decision,
      promptUsed: systemPrompt,
      responseText,
      groundedSources,
    };
  }
}
