/**
 * Pure DeepTutor-equivalent Learning Domain Models, Prerequisite DAG validation,
 * and Curriculum Generation / Revision contracts.
 */

export const KNOWLEDGE_TYPES = ['MEMORY', 'CONCEPT', 'PROCEDURE', 'DESIGN'] as const;
export type KnowledgeType = (typeof KNOWLEDGE_TYPES)[number];

export const VISUAL_TASK_TYPES = [
  'identification',
  'relationship',
  'table_graph',
  'comparison',
] as const;
export type VisualTaskType = (typeof VISUAL_TASK_TYPES)[number];

export const TOPIC_SOURCE_KINDS = [
  'goal',
  'book',
  'notebook',
  'knowledge_base',
  'file',
  'chat',
  'question_bank',
  'cowriter',
  'partner_group',
] as const;
export type TopicSourceKind = (typeof TOPIC_SOURCE_KINDS)[number];

export type TeachingStrategy = 'teach_first' | 'probe_first';

export interface TopicSource {
  readonly id: string;
  readonly kind: TopicSourceKind;
  readonly title: string;
  readonly sourcePath?: string;
  readonly content: string;
  readonly mustCover?: boolean;
}

export interface LearningObjective {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly knowledgeType: KnowledgeType;
  readonly prerequisiteIds: readonly string[];
  readonly topicSourceIds: readonly string[];
  readonly requiredVisualTasks: readonly VisualTaskType[];
  readonly deferred?: boolean;
}

export interface LearningModule {
  readonly id: string;
  readonly order: number;
  readonly title: string;
  readonly description: string;
  readonly objectives: readonly LearningObjective[];
}

export interface LearningGoal {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly targetDate?: string;
  readonly teachingStrategy: TeachingStrategy;
}

export interface SourceCoverageItem {
  readonly sourceId: string;
  readonly title: string;
  readonly coveredByObjectiveIds: readonly string[];
  readonly mustCover: boolean;
  readonly covered: boolean;
}

export interface SourceCoverageReport {
  readonly totalSources: number;
  readonly coveredSources: number;
  readonly missingMustCoverSourceIds: readonly string[];
  readonly items: readonly SourceCoverageItem[];
}

export interface LearningTopic {
  readonly id: string;
  readonly revision: number;
  readonly goal: LearningGoal;
  readonly sources: readonly TopicSource[];
  readonly modules: readonly LearningModule[];
  readonly coverageReport: SourceCoverageReport;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CurriculumDraft {
  readonly draftId: string;
  readonly goal: LearningGoal;
  readonly sources: readonly TopicSource[];
  readonly modules: readonly LearningModule[];
  readonly coverageReport: SourceCoverageReport;
  readonly stateDigest: string;
  readonly createdAt: string;
}

export interface CurriculumRevisionDiff {
  readonly addedObjectiveIds: readonly string[];
  readonly removedObjectiveIds: readonly string[];
  readonly modifiedObjectiveIds: readonly string[];
}

export interface CurriculumRevisionPreview {
  readonly topicId: string;
  readonly baseRevision: number;
  readonly stateDigest: string;
  readonly proposedModules: readonly LearningModule[];
  readonly diff: CurriculumRevisionDiff;
  readonly coverageReport: SourceCoverageReport;
}

export interface DagValidationResult {
  readonly valid: boolean;
  readonly errors: readonly string[];
  readonly topologicalOrder: readonly string[];
}

export const MAX_TOPIC_SOURCES = 16;
export const MAX_CHARS_PER_SOURCE = 4_000;
export const MAX_TOTAL_SOURCE_CHARS = 24_000;
export const MAX_OBJECTIVES_PER_MODULE = 7;

export function isQuantitativeKnowledgeType(type: KnowledgeType): boolean {
  return type === 'MEMORY' || type === 'PROCEDURE';
}

export function isQualitativeKnowledgeType(type: KnowledgeType): boolean {
  return type === 'CONCEPT' || type === 'DESIGN';
}

/** DeepTutor `module_limit_for(sources)`: `max(8, min(20, unique_source_documents))`. */
export function computeModuleLimit(sources: readonly TopicSource[]): number {
  const uniqueDocs = new Set(sources.map(s => s.sourcePath ?? s.id)).size;
  return Math.max(8, Math.min(20, uniqueDocs));
}

export function capTopicSources(sources: readonly TopicSource[]): TopicSource[] {
  const capped: TopicSource[] = [];
  let totalChars = 0;
  for (const src of sources.slice(0, MAX_TOPIC_SOURCES)) {
    const remaining = MAX_TOTAL_SOURCE_CHARS - totalChars;
    if (remaining <= 0) break;
    const text = (src.content ?? '').slice(0, Math.min(MAX_CHARS_PER_SOURCE, remaining));
    totalChars += text.length;
    capped.push({ ...src, content: text });
  }
  return capped;
}

export function listAllObjectives(modules: readonly LearningModule[]): LearningObjective[] {
  const ordered = [...modules].sort((a, b) => a.order - b.order);
  const result: LearningObjective[] = [];
  for (const mod of ordered) {
    result.push(...mod.objectives);
  }
  return result;
}

/**
 * Full DFS prerequisite cycle check, dangling prerequisite check, and source-ID validation
 * (preserving DeepTutor `objective_relations.py` semantics).
 */
export function validateCurriculumDag(
  modules: readonly LearningModule[],
  sources: readonly TopicSource[],
): DagValidationResult {
  const errors: string[] = [];
  const validSourceIds = new Set(sources.map(s => s.id));
  const objectives = listAllObjectives(modules);
  const byId = new Map<string, LearningObjective>();

  for (const mod of modules) {
    if (mod.objectives.length > MAX_OBJECTIVES_PER_MODULE) {
      errors.push(`Module "${mod.title}" exceeds max ${MAX_OBJECTIVES_PER_MODULE} objectives (${mod.objectives.length}).`);
    }
    for (const obj of mod.objectives) {
      if (byId.has(obj.id)) {
        errors.push(`Duplicate objective id "${obj.id}".`);
      }
      byId.set(obj.id, obj);
    }
  }

  for (const obj of objectives) {
    for (const prereq of obj.prerequisiteIds) {
      if (prereq === obj.id) {
        errors.push(`Prerequisite cycle: "${obj.id}" depends on itself.`);
      } else if (!byId.has(prereq)) {
        errors.push(`Dangling prerequisite "${prereq}" referenced by "${obj.id}".`);
      }
    }
    for (const srcId of obj.topicSourceIds) {
      if (validSourceIds.size > 0 && !validSourceIds.has(srcId)) {
        errors.push(`Unknown source id "${srcId}" referenced by "${obj.id}".`);
      }
    }
  }

  // DFS cycle detection + topological order
  const state = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=visiting, 2=visited
  const topo: string[] = [];
  const pathStack: string[] = [];

  const dfs = (id: string): void => {
    state.set(id, 1);
    pathStack.push(id);
    const obj = byId.get(id);
    for (const prereq of obj?.prerequisiteIds ?? []) {
      if (!byId.has(prereq)) continue;
      const st = state.get(prereq) ?? 0;
      if (st === 1) {
        const cycleStart = pathStack.indexOf(prereq);
        const cyclePath = [...pathStack.slice(cycleStart), prereq].join(' -> ');
        errors.push(`Prerequisite cycle: ${cyclePath}`);
      } else if (st === 0) {
        dfs(prereq);
      }
    }
    pathStack.pop();
    state.set(id, 2);
    topo.push(id);
  };

  for (const obj of objectives) {
    if ((state.get(obj.id) ?? 0) === 0) {
      dfs(obj.id);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    topologicalOrder: topo,
  };
}

export function computeSourceCoverage(
  modules: readonly LearningModule[],
  sources: readonly TopicSource[],
): SourceCoverageReport {
  const objectives = listAllObjectives(modules);
  const items: SourceCoverageItem[] = sources.map(src => {
    const coveredBy = objectives
      .filter(obj => obj.topicSourceIds.includes(src.id))
      .map(obj => obj.id);
    return {
      sourceId: src.id,
      title: src.title,
      coveredByObjectiveIds: coveredBy,
      mustCover: Boolean(src.mustCover),
      covered: coveredBy.length > 0,
    };
  });

  const missingMustCoverSourceIds = items
    .filter(item => item.mustCover && !item.covered)
    .map(item => item.sourceId);

  return {
    totalSources: sources.length,
    coveredSources: items.filter(i => i.covered).length,
    missingMustCoverSourceIds,
    items,
  };
}

export function diffCurriculumModules(
  before: readonly LearningModule[],
  after: readonly LearningModule[],
): CurriculumRevisionDiff {
  const beforeMap = new Map(listAllObjectives(before).map(o => [o.id, o]));
  const afterMap = new Map(listAllObjectives(after).map(o => [o.id, o]));

  const addedObjectiveIds: string[] = [];
  const removedObjectiveIds: string[] = [];
  const modifiedObjectiveIds: string[] = [];

  for (const [id, obj] of afterMap.entries()) {
    const prev = beforeMap.get(id);
    if (!prev) {
      addedObjectiveIds.push(id);
    } else if (JSON.stringify(prev) !== JSON.stringify(obj)) {
      modifiedObjectiveIds.push(id);
    }
  }
  for (const id of beforeMap.keys()) {
    if (!afterMap.has(id)) {
      removedObjectiveIds.push(id);
    }
  }

  return { addedObjectiveIds, removedObjectiveIds, modifiedObjectiveIds };
}
