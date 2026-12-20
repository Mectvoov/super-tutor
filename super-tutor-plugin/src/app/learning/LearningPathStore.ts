import type { MemoryFileAdapter } from '@/app/memory/MemoryTraceStore';
import { computeContentDigestHex } from '@/core/knowledge/ScopePolicy';
import {
  capTopicSources,
  computeModuleLimit,
  computeSourceCoverage,
  type CurriculumDraft,
  type CurriculumRevisionPreview,
  diffCurriculumModules,
  type KnowledgeType,
  type LearningGoal,
  type LearningModule,
  type LearningObjective,
  type LearningTopic,
  MAX_OBJECTIVES_PER_MODULE,
  type TopicSource,
  validateCurriculumDag,
} from '@/core/learning/CurriculumModels';

const DEFAULT_LEARNING_ROOT = '.super-tutor/learning';

export type CurriculumGeneratorHook = (input: {
  readonly goal: LearningGoal;
  readonly sources: readonly TopicSource[];
  readonly maxModules: number;
  readonly signal?: AbortSignal;
}) => Promise<readonly LearningModule[]>;

/**
 * CAS-protected Learning Path & Curriculum Store implementing DeepTutor's
 * 2-phase preview/commit curriculum generation & revision with DAG cycle checks
 * and source coverage verification.
 */
export class LearningPathStore {
  private readonly root: string;
  private readonly topics = new Map<string, LearningTopic>();
  private readonly drafts = new Map<string, CurriculumDraft>();
  private draftSeq = 0;

  constructor(
    private readonly adapter: MemoryFileAdapter,
    root: string = DEFAULT_LEARNING_ROOT,
  ) {
    this.root = root.replace(/\/+$/, '');
  }

  async load(): Promise<void> {
    this.topics.clear();
    const path = `${this.root}/paths.json`;
    if (!(await this.adapter.exists(path))) return;
    try {
      const parsed = JSON.parse(await this.adapter.read(path)) as { topics?: LearningTopic[] };
      for (const topic of parsed.topics ?? []) {
        this.topics.set(topic.id, topic);
      }
    } catch {
      // Leave empty on corrupted file
    }
  }

  listTopics(): LearningTopic[] {
    return [...this.topics.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  getTopic(topicId: string): LearningTopic | undefined {
    return this.topics.get(topicId);
  }

  /**
   * Phase 1 of 2-phase curriculum creation: generates a preview draft with DAG validation,
   * source coverage report, and `stateDigest`.
   */
  async createCurriculumDraft(options: {
    readonly goal: LearningGoal;
    readonly sources: readonly TopicSource[];
    readonly generator?: CurriculumGeneratorHook;
    readonly signal?: AbortSignal;
  }): Promise<CurriculumDraft> {
    const sources = capTopicSources(options.sources);
    const maxModules = computeModuleLimit(sources);
    const rawModules = options.generator
      ? await options.generator({
        goal: options.goal,
        sources,
        maxModules,
        signal: options.signal,
      })
      : this.buildDeterministicModules(options.goal, sources, maxModules);

    const modules = rawModules.slice(0, maxModules);
    const dag = validateCurriculumDag(modules, sources);
    if (!dag.valid) {
      throw new Error(`Invalid curriculum DAG: ${dag.errors.join('; ')}`);
    }

    const coverageReport = computeSourceCoverage(modules, sources);
    const stateDigest = await computeContentDigestHex(JSON.stringify({ goal: options.goal, modules }));
    this.draftSeq += 1;
    const draft: CurriculumDraft = {
      draftId: `draft_${Date.now()}_${this.draftSeq}`,
      goal: options.goal,
      sources,
      modules,
      coverageReport,
      stateDigest,
      createdAt: new Date().toISOString(),
    };
    this.drafts.set(draft.draftId, draft);
    return draft;
  }

  /**
   * Phase 2 of 2-phase curriculum creation: confirms a previewed draft into a persisted
   * `LearningTopic` (enforcing `mustCover` source coverage and DAG validity).
   */
  async commitCurriculumDraft(
    draftId: string,
    expectedStateDigest?: string,
  ): Promise<LearningTopic> {
    const draft = this.drafts.get(draftId);
    if (!draft) throw new Error(`Curriculum draft "${draftId}" not found.`);
    if (expectedStateDigest && draft.stateDigest !== expectedStateDigest) {
      throw new Error('Curriculum draft digest mismatch; preview again before committing.');
    }
    if (draft.coverageReport.missingMustCoverSourceIds.length > 0) {
      throw new Error(
        `Missing required must-cover sources: ${draft.coverageReport.missingMustCoverSourceIds.join(', ')}`,
      );
    }

    const now = new Date().toISOString();
    const topic: LearningTopic = {
      id: draft.goal.id || `topic_${Date.now()}`,
      revision: 1,
      goal: draft.goal,
      sources: draft.sources,
      modules: draft.modules,
      coverageReport: draft.coverageReport,
      createdAt: now,
      updatedAt: now,
    };
    this.topics.set(topic.id, topic);
    this.drafts.delete(draftId);
    await this.persist();
    return topic;
  }

  /** 2-phase revision preview with `stateDigest` and `exactDiff`. */
  async previewRevision(
    topicId: string,
    proposedModules: readonly LearningModule[],
  ): Promise<CurriculumRevisionPreview> {
    const topic = this.topics.get(topicId);
    if (!topic) throw new Error(`Learning topic "${topicId}" not found.`);

    const dag = validateCurriculumDag(proposedModules, topic.sources);
    if (!dag.valid) {
      throw new Error(`Invalid revised DAG: ${dag.errors.join('; ')}`);
    }

    const coverageReport = computeSourceCoverage(proposedModules, topic.sources);
    const diff = diffCurriculumModules(topic.modules, proposedModules);
    const stateDigest = await computeContentDigestHex(
      JSON.stringify({ topicId, revision: topic.revision, proposedModules }),
    );
    return {
      topicId,
      baseRevision: topic.revision,
      stateDigest,
      proposedModules,
      diff,
      coverageReport,
    };
  }

  /** Commits a revision with optimistic CAS revision check. */
  async commitRevision(preview: CurriculumRevisionPreview): Promise<LearningTopic> {
    const topic = this.topics.get(preview.topicId);
    if (!topic) throw new Error(`Learning topic "${preview.topicId}" not found.`);
    if (topic.revision !== preview.baseRevision) {
      throw new Error(
        `CAS revision conflict on topic "${topic.id}": expected rev ${preview.baseRevision}, current rev ${topic.revision}.`,
      );
    }
    const updated: LearningTopic = {
      ...topic,
      revision: topic.revision + 1,
      modules: preview.proposedModules,
      coverageReport: preview.coverageReport,
      updatedAt: new Date().toISOString(),
    };
    this.topics.set(topic.id, updated);
    await this.persist();
    return updated;
  }

  /** Appends a knowledge objective to an existing topic using CAS revision + DAG validation. */
  async addObjectiveToTopic(
    topicId: string,
    input: {
      readonly id?: string;
      readonly title: string;
      readonly description: string;
      readonly knowledgeType?: KnowledgeType;
      readonly prerequisiteIds?: readonly string[];
      readonly moduleId?: string;
    },
  ): Promise<{ readonly topic: LearningTopic; readonly objective: LearningObjective }> {
    const topic = this.topics.get(topicId);
    if (!topic) throw new Error(`Learning topic "${topicId}" not found.`);
    const cleanTitle = input.title.trim().slice(0, 140);
    if (!cleanTitle) throw new Error('Objective title is required.');

    const existingIds = new Set(topic.modules.flatMap(m => m.objectives.map(o => o.id)));
    const rawId = input.id?.trim() || `kp_${Date.now().toString(36)}`;
    let kpId = rawId.slice(0, 48);
    let suffix = 2;
    while (existingIds.has(kpId)) {
      kpId = `${rawId.slice(0, 42)}_${suffix++}`;
    }

    const validPrereqs = (input.prerequisiteIds ?? []).filter(id => existingIds.has(id) && id !== kpId);
    const objective: LearningObjective = {
      id: kpId,
      title: cleanTitle,
      description: input.description.trim().slice(0, 1200) || cleanTitle,
      knowledgeType: input.knowledgeType ?? 'CONCEPT',
      prerequisiteIds: validPrereqs,
      topicSourceIds: [],
      requiredVisualTasks: [],
    };

    const targetIdx = input.moduleId
      ? topic.modules.findIndex(m => m.id === input.moduleId)
      : topic.modules.length - 1;

    const proposedModules: LearningModule[] = targetIdx >= 0 && topic.modules[targetIdx].objectives.length < MAX_OBJECTIVES_PER_MODULE
      ? topic.modules.map((mod, idx) =>
        idx === targetIdx
          ? { ...mod, objectives: [...mod.objectives, objective] }
          : mod)
      : [
          ...topic.modules,
          {
            id: `mod-${topic.modules.length + 1}`,
            order: topic.modules.length + 1,
            title: cleanTitle,
            description: `Added from Knowledge Graph: ${cleanTitle}`,
            objectives: [objective],
          },
        ];

    const preview = await this.previewRevision(topicId, proposedModules);
    const updated = await this.commitRevision(preview);
    return { topic: updated, objective };
  }

  private buildDeterministicModules(
    goal: LearningGoal,
    sources: readonly TopicSource[],
    maxModules: number,
  ): LearningModule[] {
    if (sources.length === 0) {
      return [
        {
          id: 'mod-1',
          order: 1,
          title: goal.title,
          description: goal.description,
          objectives: [
            {
              id: 'kp-1',
              title: `Core foundations of ${goal.title}`,
              description: goal.description || `Understand core concepts of ${goal.title}.`,
              knowledgeType: 'CONCEPT',
              prerequisiteIds: [],
              topicSourceIds: [],
              requiredVisualTasks: [],
            },
          ],
        },
      ];
    }

    const modules: LearningModule[] = [];
    const usableSources = sources.slice(0, maxModules);
    let prevKpId: string | null = null;

    for (let i = 0; i < usableSources.length; i += 1) {
      const src = usableSources[i];
      const headings = src.content
        .split('\n')
        .map(l => l.trim())
        .filter(l => l.startsWith('#'))
        .map(l => l.replace(/^#+\s*/, '').trim())
        .filter(Boolean)
        .slice(0, MAX_OBJECTIVES_PER_MODULE);

      const titles = headings.length > 0 ? headings : [src.title];
      const objectives: LearningObjective[] = [];
      for (let j = 0; j < titles.length; j += 1) {
        const kpId = `kp-${i + 1}-${j + 1}`;
        const kType: KnowledgeType = j % 4 === 0
          ? 'CONCEPT'
          : j % 4 === 1
            ? 'MEMORY'
            : j % 4 === 2
              ? 'PROCEDURE'
              : 'DESIGN';
        objectives.push({
          id: kpId,
          title: titles[j],
          description: `Master "${titles[j]}" grounded in ${src.title}.`,
          knowledgeType: kType,
          prerequisiteIds: prevKpId ? [prevKpId] : [],
          topicSourceIds: [src.id],
          requiredVisualTasks: [],
        });
        prevKpId = kpId;
      }

      modules.push({
        id: `mod-${i + 1}`,
        order: i + 1,
        title: src.title,
        description: `Module derived from ${src.kind}: ${src.title}`,
        objectives,
      });
    }

    return modules;
  }

  private async persist(): Promise<void> {
    const path = `${this.root}/paths.json`;
    if (this.adapter.mkdir) {
      const parts = path.split('/');
      parts.pop();
      let cur = '';
      for (const p of parts) {
        cur = cur ? `${cur}/${p}` : p;
        if (!(await this.adapter.exists(cur))) await this.adapter.mkdir(cur);
      }
    }
    await this.adapter.write(path, JSON.stringify({
      version: 1,
      topics: [...this.topics.values()],
    }, null, 2));
  }
}
