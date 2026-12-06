/**
 * Pure DTO models for all DeepTutor Learning Surfaces (Phase 5.1–5.12),
 * verified directly against DeepTutor's book/models.py, agents/question, and visualizers/builtin.py.
 */

// 5.1 Immersive Reading & Watching
export type ReadingMediaKind = 'pdf' | 'epub' | 'markdown' | 'video';

export interface ReadingHighlight {
  readonly id: string;
  readonly quote: string;
  readonly annotation?: string;
  readonly location: string; // e.g. "page:4" | "heading:Intro" | "time:02:15"
  readonly createdAt: string;
}

export interface VideoTranscriptSegment {
  readonly startSec: number;
  readonly endSec: number;
  readonly text: string;
}

export interface ReadingSessionRecord {
  readonly id: string;
  readonly title: string;
  readonly mediaKind: ReadingMediaKind;
  readonly sourcePath: string;
  readonly progressPercent: number;
  readonly lastLocation: string;
  readonly totalMinutesSpent: number;
  readonly starred: boolean;
  readonly highlights: readonly ReadingHighlight[];
  readonly transcript?: readonly VideoTranscriptSegment[];
  readonly updatedAt: string;
}

export interface ReadingAnalyticsSummary {
  readonly totalItems: number;
  readonly completedItems: number;
  readonly totalMinutesSpent: number;
  readonly totalHighlights: number;
}

// 5.2 Interactive Books (all 19 BlockTypes verified from DeepTutor/deeptutor/book/models.py)
export const BOOK_BLOCK_TYPES = [
  'text',
  'callout',
  'quiz',
  'user_note',
  'figure',
  'interactive',
  'animation',
  'code',
  'timeline',
  'flash_cards',
  'deep_dive',
  'section',
  'concept_graph',
  'diagnostic',
  'pretest',
  'retrieval_practice',
  'error_diagnosis',
  'module_test',
  'progress_dashboard',
] as const;

export type BookBlockType = (typeof BOOK_BLOCK_TYPES)[number];

export const EDITABLE_BOOK_BLOCK_TYPES: ReadonlySet<BookBlockType> = new Set([
  'text',
  'user_note',
  'callout',
]);

export interface BookBlock {
  readonly id: string;
  readonly type: BookBlockType;
  readonly title?: string;
  readonly content: string;
  readonly data?: Readonly<Record<string, unknown>>;
}

export interface BookPage {
  readonly id: string;
  readonly title: string;
  readonly blocks: readonly BookBlock[];
  readonly completed: boolean;
}

export interface BookChapter {
  readonly id: string;
  readonly order: number;
  readonly title: string;
  readonly summary: string;
  readonly pages: readonly BookPage[];
}

export interface InteractiveBookRecord {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  readonly depth: 'primer' | 'standard' | 'reference';
  readonly conceptGraphMermaid: string;
  readonly chapters: readonly BookChapter[];
  readonly updatedAt: string;
}

// 5.3 Notebooks & Co-Writer
export interface NotebookEntry {
  readonly id: string;
  readonly title: string;
  readonly question?: string;
  readonly content: string;
  readonly sourceRef?: string;
  readonly favorite: boolean;
  readonly tags: readonly string[];
  readonly updatedAt: string;
}

export interface NotebookCollection {
  readonly id: string;
  readonly name: string;
  readonly entries: readonly NotebookEntry[];
  readonly updatedAt: string;
}

export interface CoWriterProposal {
  readonly proposalId: string;
  readonly targetNotePath: string;
  readonly mode: 'append' | 'replace_block' | 'create_note';
  readonly instruction: string;
  readonly proposedText: string;
  readonly status: 'pending' | 'applied' | 'rejected';
  readonly createdAt: string;
}

// 5.5 Deep Questions & Mimic (all 6 verified DeepTutor question types)
export const DEEP_QUESTION_TYPES = [
  'choice',
  'concept',
  'fill_in_blank',
  'short_answer',
  'written',
  'coding',
] as const;

export type DeepQuestionType = (typeof DEEP_QUESTION_TYPES)[number];
export type QuestionDifficulty = 'easy' | 'medium' | 'hard';

export interface GeneratedDeepQuestion {
  readonly id: string;
  readonly questionType: DeepQuestionType;
  readonly difficulty: QuestionDifficulty;
  readonly topic: string;
  readonly prompt: string;
  readonly options?: readonly { readonly label: string; readonly text: string }[];
  readonly referenceAnswer: string;
  readonly explanation: string;
  readonly sourceRef?: string;
  readonly mimickedFrom?: string;
}

// 5.6 Deep Solve
export interface DeepSolveStep {
  readonly stepNumber: number;
  readonly title: string;
  readonly reasoning: string;
  readonly derivation?: string;
  readonly hint: string;
  readonly verified: boolean;
}

export interface DeepSolveSession {
  readonly id: string;
  readonly problem: string;
  readonly steps: readonly DeepSolveStep[];
  readonly revealedHints: number;
  readonly finalAnswer: string;
  readonly verified: boolean;
  readonly groundedSources: readonly string[];
  readonly followups: readonly { readonly question: string; readonly answer: string }[];
  readonly updatedAt: string;
}

// 5.7 Learning Journal
export interface LearningJournalEntry {
  readonly id: string;
  readonly date: string;
  readonly title: string;
  readonly activitySummary: string;
  readonly reflection: string;
  readonly mood?: string;
  readonly linkedTopicIds: readonly string[];
  readonly createdAt: string;
}

// 5.8 Deep Research
export interface DeepResearchTask {
  readonly id: string;
  readonly subQuestion: string;
  readonly status: 'pending' | 'running' | 'completed' | 'cancelled' | 'failed';
  readonly findings?: string;
  readonly citations: readonly string[];
}

export interface DeepResearchRun {
  readonly id: string;
  readonly topic: string;
  readonly refinedQuery: string;
  readonly status: 'running' | 'completed' | 'cancelled' | 'failed';
  readonly tasks: readonly DeepResearchTask[];
  readonly reportMarkdown: string;
  readonly citations: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

// 5.9 Visualizers (all 8 verified DeepTutor built-in/bundled visualizers)
export const VISUALIZER_IDS = [
  'svg',
  'mermaid',
  'mindmap',
  'chartjs',
  'html',
  'manim_video',
  'manim_image',
  'geogebra',
] as const;

export type VisualizerId = (typeof VISUALIZER_IDS)[number];

export interface VisualizationArtifact {
  readonly id: string;
  readonly visualizerId: VisualizerId;
  readonly title: string;
  readonly payload: string;
  readonly sandboxed: boolean;
  readonly validationPassed: boolean;
  readonly validationError?: string;
  readonly createdAt: string;
}

// 5.10 – 5.12 Optional Sidecar Media Workflows
export interface MediaSidecarEndpointConfig {
  readonly manimEndpointUrl?: string;
  readonly remotionEndpointUrl?: string;
  readonly ttsEndpointUrl?: string;
  readonly apiKey?: string;
}

export interface ManimAnimationJob {
  readonly id: string;
  readonly concept: string;
  readonly storyboard: string;
  readonly pythonCode: string;
  readonly status: 'code_ready' | 'rendered' | 'sidecar_not_configured' | 'error';
  readonly outputMediaUrl?: string;
  readonly visualReviewNotes?: string;
  readonly errorMessage?: string;
}

export interface VideoLessonScene {
  readonly sceneIndex: number;
  readonly title: string;
  readonly narrationScript: string;
  readonly visualCue: string;
  readonly durationSec: number;
}

export interface VideoLessonProject {
  readonly id: string;
  readonly title: string;
  readonly scenes: readonly VideoLessonScene[];
  readonly status: 'storyboard_ready' | 'rendered' | 'sidecar_not_configured' | 'error';
  readonly outputVideoUrl?: string;
  readonly errorMessage?: string;
}

export interface AudioOverviewJob {
  readonly id: string;
  readonly title: string;
  readonly voice: string;
  readonly script: string;
  readonly sourceRefs: readonly string[];
  readonly status: 'script_ready' | 'synthesized' | 'sidecar_not_configured' | 'error';
  readonly outputAudioUrl?: string;
  readonly errorMessage?: string;
}
