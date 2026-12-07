import {
  type SessionToolName,
  TOOL_CLAUDIAN_CONSULT_SUBAGENT,
  TOOL_CLAUDIAN_LIST_DESTINATIONS,
  TOOL_CLAUDIAN_READ_MEMORY,
  TOOL_CLAUDIAN_READ_SESSION,
  TOOL_CLAUDIAN_READ_SOURCE,
  TOOL_CLAUDIAN_SEARCH_KNOWLEDGE,
  TOOL_CLAUDIAN_SEND_MESSAGE,
  TOOL_CLAUDIAN_WRITE_MEMORY,
  TOOL_SUPER_TUTOR_OBSIDIAN,
} from '@/core/tools/toolNames';

import { decodeEcosystemRequest, type EcosystemRequest } from './EcosystemTool';

export type SessionToolSessionStatus = 'idle' | 'running' | 'awaiting-user';

export interface SessionToolSessionSummary {
  readonly sessionId: string;
  readonly title: string;
  readonly provider: string;
  readonly status: SessionToolSessionStatus;
  /** Informational only: the focused view's active conversation. Never used for routing. */
  readonly active: boolean;
  /** Present only on the calling session's own row. */
  readonly self?: true;
}

export interface SessionToolListDestinationsArgs {
  readonly includeProviders: boolean;
  /** Maximum number of sessions, 1 to 200. */
  readonly limit: number;
  /** List only the calling session's live project members; the decoder sets it only when true. */
  readonly project?: boolean;
  /** Also list live projects for a new session; the decoder sets it only when true. */
  readonly includeProjects?: boolean;
}

export interface SessionToolProjectDestination {
  readonly projectId: string;
  readonly name: string;
  /** Present only on the calling session's project, which a new session joins when projectId is omitted. */
  readonly current?: true;
}

export interface SessionToolReasoningDestination {
  readonly options: readonly string[];
  /** Level a new session would use when reasoning is omitted. */
  readonly default: string;
}

export interface SessionToolModelDestination {
  readonly id: string;
  /** Model a new session uses when provider and model are omitted. */
  readonly default?: true;
  /** Present only for models with reasoning effort control. */
  readonly reasoning?: SessionToolReasoningDestination;
}

export interface SessionToolProviderDestination {
  readonly provider: string;
  /** Provider a new session would use when provider is omitted. */
  readonly default?: true;
  readonly models: readonly SessionToolModelDestination[];
}

export interface SessionToolDestinations {
  /** Most recently active first, capped at the requested limit. */
  readonly sessions: readonly SessionToolSessionSummary[];
  /** Present when more sessions exist than the limit allowed. */
  readonly truncated?: true;
  /** Enabled providers; present only when requested. */
  readonly providers?: readonly SessionToolProviderDestination[];
  /** Live, non-archived projects; present only when requested. */
  readonly projects?: readonly SessionToolProjectDestination[];
}

/** How a message reaches a recipient; omitted means queue. */
export type SessionToolSendMode = 'steer' | 'interrupt';

export interface SessionToolSendMessageArgs {
  /** Omitted to create a new session. */
  readonly sessionId?: string;
  /** Required except for an interrupt that only stops the recipient. */
  readonly text?: string;
  /** Steer and interrupt need sessionId. */
  readonly mode?: SessionToolSendMode;
  /** New sessions only. */
  readonly provider?: string;
  /** Initial choice for a new session; a persistent switch for an existing one. */
  readonly model?: string;
  /** Initial choice for a new session; a persistent switch for an existing one. */
  readonly reasoning?: string;
  /** New sessions only; omitted joins the caller's project, if any. */
  readonly projectId?: string;
}

/** `started` and `queued` report mailbox admission, never provider acceptance or completion. */
export type SessionToolDeliveryStatus = 'started' | 'queued';

/**
 * A send's outcome: mailbox admission, or `steered` (accepted into the running turn), `uncertain`
 * (a steer that may have arrived; never resent), `interrupted` (running work stopped; any message is
 * next) or `idle` (an interrupt without a message found nothing running).
 */
export type SessionToolSendStatus = SessionToolDeliveryStatus | 'steered' | 'uncertain' | 'interrupted' | 'idle';

export interface SessionToolSendMessageResult {
  readonly sessionId: string;
  /** Recipient title at admission. */
  readonly title: string;
  /** Recipient provider id. */
  readonly provider: string;
  readonly status: SessionToolSendStatus;
}

export interface SessionToolReadSessionArgs {
  readonly sessionId: string;
  /** Session turn number; only turns before it are returned. Omitted for the latest turns. */
  readonly beforeTurn?: number;
}

export interface SessionToolReadSessionResult {
  readonly sessionId: string;
  readonly title: string;
  readonly provider: string;
  readonly status: SessionToolSessionStatus;
  /** Markdown transcript: a header, then each returned turn's prompt and final reply. */
  readonly content: string;
  /** First and last returned turn numbers; both 0 when no turn is returned. */
  readonly fromTurn: number;
  readonly toTurn: number;
  /** Completed turns in the session; a running turn is not counted. */
  readonly totalTurns: number;
}

export interface SessionToolConsultSubagentArgs {
  readonly subagentId: string;
  readonly prompt: string;
  readonly contextSummary?: string;
}

export interface SessionToolConsultSubagentResult {
  readonly status: 'completed' | 'cancelled' | 'budget_exceeded' | 'unavailable' | 'error';
  readonly subagentId: string;
  readonly text?: string;
  readonly sessionId?: string;
  readonly consultsRemaining?: number;
  readonly errorMessage?: string;
}

export interface SessionToolReadMemoryArgs {
  readonly query?: string;
  readonly layer?: 'L2' | 'L3' | 'all';
  readonly slot?: string;
  readonly limit?: number;
}

export interface SessionToolReadMemoryResult {
  readonly content: string;
  readonly hits?: readonly {
    readonly layer: 'L2' | 'L3';
    readonly slotOrSurface: string;
    readonly entryId: string;
    readonly text: string;
    readonly refs: readonly string[];
  }[];
}

export interface SessionToolWriteMemoryArgs {
  readonly text: string;
  readonly section?: string;
}

export interface SessionToolWriteMemoryResult {
  readonly status: 'written' | 'duplicate' | 'rejected';
  readonly entryId?: string;
  readonly message: string;
}

export interface SessionToolReadSourceArgs {
  readonly sourceId: string;
}

export interface SessionToolReadSourceResult {
  readonly found: boolean;
  readonly sourceId: string;
  readonly kind?: 'history' | 'memory' | 'vault' | 'kb';
  readonly title?: string;
  readonly content?: string;
  readonly refs?: readonly string[];
  readonly errorMessage?: string;
}

export interface SessionToolSearchKnowledgeArgs {
  readonly query: string;
  readonly pipeline?: string;
  readonly topK?: number;
}

export interface SessionToolSearchKnowledgeResult {
  readonly hits: readonly {
    readonly evidenceId: string;
    readonly sourcePath: string;
    readonly obsidianLinkText: string;
    readonly excerpt: string;
  }[];
  readonly warning?: string;
}

export type SessionToolCall =
  | { readonly tool: typeof TOOL_SUPER_TUTOR_OBSIDIAN; readonly args: EcosystemRequest }
  | { readonly tool: typeof TOOL_CLAUDIAN_LIST_DESTINATIONS; readonly args: SessionToolListDestinationsArgs }
  | { readonly tool: typeof TOOL_CLAUDIAN_SEND_MESSAGE; readonly args: SessionToolSendMessageArgs }
  | { readonly tool: typeof TOOL_CLAUDIAN_READ_SESSION; readonly args: SessionToolReadSessionArgs }
  | { readonly tool: typeof TOOL_CLAUDIAN_CONSULT_SUBAGENT; readonly args: SessionToolConsultSubagentArgs }
  | { readonly tool: typeof TOOL_CLAUDIAN_READ_MEMORY; readonly args: SessionToolReadMemoryArgs }
  | { readonly tool: typeof TOOL_CLAUDIAN_WRITE_MEMORY; readonly args: SessionToolWriteMemoryArgs }
  | { readonly tool: typeof TOOL_CLAUDIAN_READ_SOURCE; readonly args: SessionToolReadSourceArgs }
  | { readonly tool: typeof TOOL_CLAUDIAN_SEARCH_KNOWLEDGE; readonly args: SessionToolSearchKnowledgeArgs };

export type SessionToolCallDecodeResult =
  | { readonly ok: true; readonly call: SessionToolCall }
  | { readonly ok: false; readonly error: string };

/** Transport-neutral tool result; adapters translate it into their native tool output. */
export interface SessionToolResult {
  readonly isError: boolean;
  readonly text: string;
}

export interface SessionToolCallRequest {
  /** Unvalidated native tool name. */
  readonly name: string;
  /** Unvalidated native arguments. */
  readonly args: unknown;
  /** Aborted when the native caller cancels the call or disconnects. */
  readonly signal: AbortSignal;
  /** Native tool-use id, when the transport carries one. */
  readonly nativeToolUseId?: string;
}

export type SessionToolCallHandler = (request: SessionToolCallRequest) => Promise<SessionToolResult>;

/** Plain type-and-description properties: some native schema dialects reject range keywords. */
interface SessionToolProperty {
  readonly type: 'string' | 'boolean' | 'integer';
  readonly description: string;
}

export interface SessionToolInputSchema {
  readonly type: 'object';
  readonly properties: Readonly<Record<string, SessionToolProperty>>;
  readonly required?: readonly string[];
  readonly additionalProperties: false;
}

export interface SessionToolSpec {
  readonly name: SessionToolName;
  readonly description: string;
  readonly inputSchema: SessionToolInputSchema;
}

const LIST_LIMIT_DEFAULT = 50;
const LIST_LIMIT_MAX = 200;
const LIST_OPTIONS_HINT = `Call ${TOOL_CLAUDIAN_LIST_DESTINATIONS} with includeProviders: true to see the options.`;
const LIST_PROJECTS_HINT = `Call ${TOOL_CLAUDIAN_LIST_DESTINATIONS} with includeProjects: true to see the options.`;

const LIST_DESTINATIONS_PROPERTIES = {
  includeProviders: {
    type: 'boolean',
    description: 'Also return the enabled providers with their models and reasoning levels for starting a new session. Defaults to false.',
  },
  limit: {
    type: 'integer',
    description: `Maximum number of sessions to return, from 1 to ${LIST_LIMIT_MAX}. Defaults to ${LIST_LIMIT_DEFAULT}.`,
  },
  project: {
    type: 'boolean',
    description: 'Return only sessions in the calling session\'s Super Tutor project, excluding archived ones. Fails when the calling session is not in a project. Defaults to false.',
  },
  includeProjects: {
    type: 'boolean',
    description: 'Also return the non-archived Super Tutor projects a new session can start in. Defaults to false.',
  },
} as const satisfies Record<string, SessionToolProperty>;

const SEND_MESSAGE_PROPERTIES = {
  sessionId: {
    type: 'string',
    description: `Recipient sessionId from ${TOOL_CLAUDIAN_LIST_DESTINATIONS}, or the session_id of a received message. Omit to create a new session.`,
  },
  text: {
    type: 'string',
    description: 'Message for the recipient. Include everything it needs; it cannot see this conversation. Required, except that mode "interrupt" without text only stops the recipient.',
  },
  mode: {
    type: 'string',
    description: [
      '"queue" (default): delivered when the recipient finishes its current work.',
      '"steer": added to the recipient\'s running turn; it is queued instead when there is no running turn to join.',
      '"interrupt": stops the recipient\'s current work like the user\'s Stop, then delivers the message first.',
      '"steer" and "interrupt" need sessionId.',
    ].join(' '),
  },
  provider: {
    type: 'string',
    description: `Provider for a new session; requires model. Only valid when sessionId is omitted; omit both to use the user's new-tab provider and model. ${LIST_OPTIONS_HINT}`,
  },
  model: {
    type: 'string',
    description: [
      'Model id. For a new session, sets its initial model, from provider when given, otherwise from the user\'s new-tab provider (omit to use the new-tab model).',
      'With sessionId, switches that session\'s selection, which persists for its later turns; must belong to that session\'s provider.',
      LIST_OPTIONS_HINT,
    ].join(' '),
  },
  reasoning: {
    type: 'string',
    description: [
      'Reasoning level, only for models with reasoning levels. For a new session, sets its initial level (defaults to the model\'s default level).',
      'With sessionId, switches that session\'s selection, which persists for its later turns; applies to the model it will use.',
      LIST_OPTIONS_HINT,
    ].join(' '),
  },
  projectId: {
    type: 'string',
    description: [
      'Super Tutor project for a new session; its first turn uses that project\'s instructions and memory.',
      'Only valid when sessionId is omitted; omit to join the calling session\'s project, if any.',
      LIST_PROJECTS_HINT,
    ].join(' '),
  },
} as const satisfies Record<string, SessionToolProperty>;

const READ_SESSION_PROPERTIES = {
  sessionId: {
    type: 'string',
    description: `Session to read: a sessionId from ${TOOL_CLAUDIAN_LIST_DESTINATIONS}, the id of a <context_session>, or the session_id of a received message.`,
  },
  beforeTurn: {
    type: 'integer',
    description: 'Return only turns before this turn number, to page back from an earlier result\'s fromTurn. Omit for the latest turns.',
  },
} as const satisfies Record<string, SessionToolProperty>;

const CONSULT_SUBAGENT_PROPERTIES = {
  subagentId: {
    type: 'string',
    description: 'Registered subagent id to consult.',
  },
  prompt: {
    type: 'string',
    description: 'Task or question to delegate to the subagent.',
  },
  contextSummary: {
    type: 'string',
    description: 'Optional compact context summary to share with the subagent.',
  },
} as const satisfies Record<string, SessionToolProperty>;

const READ_MEMORY_PROPERTIES = {
  query: {
    type: 'string',
    description: 'Optional search query across learner memory (L2/L3). Omit to read concatenated L3 memory.',
  },
  layer: {
    type: 'string',
    description: 'Optional memory layer filter: "L2", "L3", or "all".',
  },
  slot: {
    type: 'string',
    description: 'Optional L3 slot (recent, profile, scope, preferences) or L2 surface name.',
  },
  limit: {
    type: 'integer',
    description: 'Maximum search hits to return (1-50).',
  },
} as const satisfies Record<string, SessionToolProperty>;

const WRITE_MEMORY_PROPERTIES = {
  text: {
    type: 'string',
    description: 'Learner preference statement to record in L3/preferences.md (max 240 chars).',
  },
  section: {
    type: 'string',
    description: 'Optional section heading inside preferences.md.',
  },
} as const satisfies Record<string, SessionToolProperty>;

const READ_SOURCE_PROPERTIES = {
  sourceId: {
    type: 'string',
    description: 'Source identifier to retrieve (e.g. "history:<id>", "memory:<m_ULID>", or vault/KB citation).',
  },
} as const satisfies Record<string, SessionToolProperty>;

const SEARCH_KNOWLEDGE_PROPERTIES = {
  query: {
    type: 'string',
    description: 'Search query across indexed Obsidian Vault notes and Super Tutor Knowledge Bases.',
  },
  pipeline: {
    type: 'string',
    description: 'Optional RAG pipeline id (llamaindex, lightrag, graphrag, pageindex_oss, etc.).',
  },
  topK: {
    type: 'integer',
    description: 'Maximum grounded hits to return (1-20).',
  },
} as const satisfies Record<string, SessionToolProperty>;

const OBSIDIAN_PROPERTIES = {
  target: { type: 'string', description: 'excalidraw, canvas, pdf, tasknotes, or spaced_repetition' },
  action: { type: 'string', description: 'status, open, read, create, patch, annotate (pdf), complete/timer (tasknotes), or review (spaced_repetition)' },
  path: { type: 'string', description: 'Exact Vault-relative path (.canvas, .md, or .pdf). Omit for status or active pdf/tasknotes read.' },
  revision: { type: 'string', description: 'For canvas/excalidraw patch only, use the exact revision returned by read.' },
  changes: { type: 'string', description: 'Ordered JSON list for create or patch. Operations are {action:"add",id,x,y,text?,file?,shape?}, {action:"edit",id,text}, {action:"move",id,x,y}, {action:"delete",id}, {action:"connect",id,from,to}. For Canvas, use file with an existing Markdown path to link a note. For Excalidraw, shape can be rectangle, ellipse or diamond.' },
  page: { type: 'integer', description: 'For pdf open or annotate: 1-based physical PDF page number.' },
  notePath: { type: 'string', description: 'For pdf annotate: optional Vault-relative Markdown (.md) study note path.' },
  quote: { type: 'string', description: 'For pdf annotate: learner-selected excerpt from the PDF (untrusted study text).' },
  annotation: { type: 'string', description: 'For pdf annotate: concise study note or explanation to append with the PDF citation.' },
  view: { type: 'string', description: 'For tasknotes read: all, today, overdue, or week.' },
  topicId: { type: 'string', description: 'For tasknotes or spaced_repetition: optional Super Tutor learning topic ID to link or filter.' },
  kpId: { type: 'string', description: 'For tasknotes or spaced_repetition create: optional knowledge point ID to link.' },
  title: { type: 'string', description: 'For tasknotes create/patch: task title.' },
  priority: { type: 'string', description: 'For tasknotes create/patch: task priority (e.g. high, normal, low).' },
  due: { type: 'string', description: 'For tasknotes create/patch: due date (YYYY-MM-DD).' },
  scheduled: { type: 'string', description: 'For tasknotes create/patch: scheduled date (YYYY-MM-DD).' },
  statusValue: { type: 'string', description: 'For tasknotes patch: target status value.' },
  timerAction: { type: 'string', description: 'For tasknotes timer: start, stop, pomodoro_start, or pomodoro_stop.' },
  deckTag: { type: 'string', description: 'For spaced_repetition create: deck tag such as #flashcards/topic.' },
  cards: { type: 'string', description: 'For spaced_repetition create: JSON array of {format:"single_line"|"single_line_reversed"|"multiline"|"multiline_reversed"|"cloze",front,back?,sourceRef?}. Never include <!--SR:...--> comments.' },
} as const satisfies Record<string, SessionToolProperty>;

export const SESSION_TOOL_SPECS: readonly SessionToolSpec[] = [
  {
    name: TOOL_CLAUDIAN_LIST_DESTINATIONS,
    description: [
      `List where ${TOOL_CLAUDIAN_SEND_MESSAGE} can deliver: existing Super Tutor chat sessions and, on request, options for a new session.`,
      'Returns {sessions, truncated?, providers?}.',
      'sessions is a list of {sessionId, title, provider, status, active, self?}, most recently active first and capped by limit; truncated is true when more exist.',
      'status is "idle", "running", or "awaiting-user"; active marks the session the user is viewing; self: true marks the calling session, which cannot be messaged.',
      'With includeProviders: true, providers lists the enabled providers as {provider, default?, models: [{id, default?, reasoning?: {options, default}}]};',
      'default marks what a new session uses when provider, model, or reasoning is omitted, and reasoning appears only for models with reasoning levels.',
      'With includeProjects: true, projects lists the non-archived projects as {projectId, name, current?}; current marks the calling session\'s project.',
    ].join(' '),
    inputSchema: { type: 'object', properties: LIST_DESTINATIONS_PROPERTIES, additionalProperties: false },
  },
  {
    name: TOOL_CLAUDIAN_SEND_MESSAGE,
    description: [
      'Send a message to another Super Tutor chat session, or omit sessionId to start a new one.',
      'The message starts a turn in the recipient, or queues until it is free.',
      'Returns {sessionId, title, provider, status} immediately, naming the recipient; it does not wait for the turn or a reply.',
      'status is "started" or "queued" for a delivered message, "steered" when it joined the running turn, "uncertain" when a steer may or may not have arrived (do not resend),',
      '"interrupted" when running work was stopped (the message, if any, is next), or "idle" when an interrupt without text found nothing running.',
      'A session cannot message itself.',
      'Messages from other sessions arrive wrapped in <session_message from="…" session_id="…">.',
      `Replying is optional: call ${TOOL_CLAUDIAN_SEND_MESSAGE} with that session_id only if a response is needed.`,
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: SEND_MESSAGE_PROPERTIES,
      additionalProperties: false,
    },
  },
  {
    name: TOOL_CLAUDIAN_READ_SESSION,
    description: [
      'Read another Super Tutor chat session: each turn\'s user prompt and final reply, without tool calls or thinking.',
      'Use it for a session the user mentions as <context_session id="…">, or to check on a session you messaged.',
      'Returns {sessionId, title, provider, status, content, fromTurn, toTurn, totalTurns}; content is Markdown with turns numbered from 1.',
      'It holds the latest completed turns that fit; a turn still running is left out.',
      'When fromTurn is greater than 1, pass it as beforeTurn to read earlier turns.',
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: READ_SESSION_PROPERTIES,
      required: ['sessionId'],
      additionalProperties: false,
    },
  },
  {
    name: TOOL_CLAUDIAN_CONSULT_SUBAGENT,
    description: [
      'Consult a registered Super Tutor subagent with a focused task and receive its reply.',
      'Reuses the subagent session bound to this conversation and enforces per-turn consultation budgets and recursion limits.',
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: CONSULT_SUBAGENT_PROPERTIES,
      required: ['subagentId', 'prompt'],
      additionalProperties: false,
    },
  },
  {
    name: TOOL_CLAUDIAN_READ_MEMORY,
    description: 'Read or search persistent Super Tutor learner memory (L2 per-surface & L3 profile/recent/scope/preferences), separated from chat history.',
    inputSchema: {
      type: 'object',
      properties: READ_MEMORY_PROPERTIES,
      additionalProperties: false,
    },
  },
  {
    name: TOOL_CLAUDIAN_WRITE_MEMORY,
    description: 'Persist an explicit learner preference to L3/preferences.md with deduplication and ULID provenance anchor.',
    inputSchema: {
      type: 'object',
      properties: WRITE_MEMORY_PROPERTIES,
      required: ['text'],
      additionalProperties: false,
    },
  },
  {
    name: TOOL_CLAUDIAN_READ_SOURCE,
    description: 'Retrieve a referenced source by ID, including compacted conversation history (history:<id>) and memory anchors (memory:<m_ULID>).',
    inputSchema: {
      type: 'object',
      properties: READ_SOURCE_PROPERTIES,
      required: ['sourceId'],
      additionalProperties: false,
    },
  },
  {
    name: TOOL_CLAUDIAN_SEARCH_KNOWLEDGE,
    description: 'Search Obsidian Vault and Super Tutor Knowledge Bases via hybrid RAG and return verifiable grounded citations (src:<id>).',
    inputSchema: {
      type: 'object',
      properties: SEARCH_KNOWLEDGE_PROPERTIES,
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: TOOL_SUPER_TUTOR_OBSIDIAN,
    description: 'Work with Obsidian learning visuals, PDF reading, and TaskNotes task/time/Pomodoro management. Choose Excalidraw for designed drawings, Canvas for knowledge maps linked to notes, pdf to inspect/jump/annotate PDFs (PDFs are strictly read-only), and tasknotes to inspect today/overdue/week study tasks, create/update/complete tasks linked to learning objectives, track time, or run Pomodoro (TaskNotes is authoritative for tasks; completing a task does NOT automatically increase knowledge mastery). Use status to check availability. All write/timer operations require learner confirmation in Obsidian. Respect denial and never retry through native file tools.',
    inputSchema: { type: 'object', properties: OBSIDIAN_PROPERTIES, required: ['target', 'action'], additionalProperties: false },
  },
];

export function decodeSessionToolCall(name: string, args: unknown): SessionToolCallDecodeResult {
  if (name === TOOL_SUPER_TUTOR_OBSIDIAN) {
    const record = args as Record<string, unknown> | null;
    const request = record && typeof record === 'object' && !Array.isArray(record)
      && Object.keys(record).every(key => Object.hasOwn(OBSIDIAN_PROPERTIES, key)) && decodeEcosystemRequest(record);
    return request ? { ok: true, call: { tool: name, args: request } }
      : { ok: false, error: 'Invalid Obsidian integration arguments.' };
  }
  if (
    name !== TOOL_CLAUDIAN_LIST_DESTINATIONS
    && name !== TOOL_CLAUDIAN_SEND_MESSAGE
    && name !== TOOL_CLAUDIAN_READ_SESSION
    && name !== TOOL_CLAUDIAN_CONSULT_SUBAGENT
    && name !== TOOL_CLAUDIAN_READ_MEMORY
    && name !== TOOL_CLAUDIAN_WRITE_MEMORY
    && name !== TOOL_CLAUDIAN_READ_SOURCE
    && name !== TOOL_CLAUDIAN_SEARCH_KNOWLEDGE
  ) {
    return { ok: false, error: `Unknown session tool "${name}".` };
  }
  const input = args ?? {};
  if (typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: 'Tool arguments must be an object.' };
  }
  const record = input as Record<string, unknown>;
  const properties = name === TOOL_CLAUDIAN_SEND_MESSAGE ? SEND_MESSAGE_PROPERTIES
    : name === TOOL_CLAUDIAN_READ_SESSION ? READ_SESSION_PROPERTIES
      : name === TOOL_CLAUDIAN_CONSULT_SUBAGENT ? CONSULT_SUBAGENT_PROPERTIES
        : name === TOOL_CLAUDIAN_READ_MEMORY ? READ_MEMORY_PROPERTIES
          : name === TOOL_CLAUDIAN_WRITE_MEMORY ? WRITE_MEMORY_PROPERTIES
            : name === TOOL_CLAUDIAN_READ_SOURCE ? READ_SOURCE_PROPERTIES
              : name === TOOL_CLAUDIAN_SEARCH_KNOWLEDGE ? SEARCH_KNOWLEDGE_PROPERTIES
                : LIST_DESTINATIONS_PROPERTIES;
  const unexpected = Object.keys(record).find(key => !Object.hasOwn(properties, key));
  if (unexpected !== undefined) {
    return { ok: false, error: `Unexpected argument "${unexpected}".` };
  }
  // Null is accepted as omitted: some native harnesses send null for absent optionals.
  if (name === TOOL_CLAUDIAN_LIST_DESTINATIONS) {
    const includeProviders = record.includeProviders ?? false;
    if (typeof includeProviders !== 'boolean') {
      return { ok: false, error: '"includeProviders" must be a boolean.' };
    }
    const limit = record.limit ?? LIST_LIMIT_DEFAULT;
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > LIST_LIMIT_MAX) {
      return { ok: false, error: `"limit" must be an integer from 1 to ${LIST_LIMIT_MAX}.` };
    }
    const project = record.project ?? false;
    if (typeof project !== 'boolean') {
      return { ok: false, error: '"project" must be a boolean.' };
    }
    const includeProjects = record.includeProjects ?? false;
    if (typeof includeProjects !== 'boolean') {
      return { ok: false, error: '"includeProjects" must be a boolean.' };
    }
    return { ok: true, call: { tool: name, args: {
      includeProviders, limit, ...(project ? { project } : {}), ...(includeProjects ? { includeProjects } : {}),
    } } };
  }
  if (name === TOOL_CLAUDIAN_READ_SESSION) {
    const { sessionId } = record;
    if (typeof sessionId !== 'string' || sessionId.trim() === '') {
      return { ok: false, error: '"sessionId" must be a non-empty string.' };
    }
    const beforeTurn = record.beforeTurn ?? undefined;
    if (beforeTurn !== undefined && (typeof beforeTurn !== 'number' || !Number.isInteger(beforeTurn) || beforeTurn < 1)) {
      return { ok: false, error: '"beforeTurn" must be a positive integer.' };
    }
    return { ok: true, call: { tool: name, args: { sessionId, ...(beforeTurn !== undefined ? { beforeTurn } : {}) } } };
  }
  if (name === TOOL_CLAUDIAN_CONSULT_SUBAGENT) {
    const { subagentId, prompt, contextSummary } = record;
    if (typeof subagentId !== 'string' || subagentId.trim() === '') {
      return { ok: false, error: '"subagentId" must be a non-empty string.' };
    }
    if (typeof prompt !== 'string' || prompt.trim() === '') {
      return { ok: false, error: '"prompt" must be a non-empty string.' };
    }
    if (contextSummary !== undefined && contextSummary !== null && typeof contextSummary !== 'string') {
      return { ok: false, error: '"contextSummary" must be a string.' };
    }
    return {
      ok: true,
      call: {
        tool: name,
        args: {
          subagentId: subagentId.trim(),
          prompt,
          ...(typeof contextSummary === 'string' && contextSummary.trim() ? { contextSummary } : {}),
        },
      },
    };
  }
  if (name === TOOL_CLAUDIAN_READ_MEMORY) {
    const query = record.query ?? undefined;
    const layer = record.layer ?? undefined;
    const slot = record.slot ?? undefined;
    const limit = record.limit ?? undefined;
    if (query !== undefined && typeof query !== 'string') {
      return { ok: false, error: '"query" must be a string.' };
    }
    if (layer !== undefined && layer !== 'L2' && layer !== 'L3' && layer !== 'all') {
      return { ok: false, error: '"layer" must be "L2", "L3", or "all".' };
    }
    if (slot !== undefined && typeof slot !== 'string') {
      return { ok: false, error: '"slot" must be a string.' };
    }
    if (limit !== undefined && (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 50)) {
      return { ok: false, error: '"limit" must be an integer from 1 to 50.' };
    }
    return {
      ok: true,
      call: {
        tool: name,
        args: {
          ...(typeof query === 'string' && query.trim() ? { query: query.trim() } : {}),
          ...(layer ? { layer } : {}),
          ...(typeof slot === 'string' && slot.trim() ? { slot: slot.trim() } : {}),
          ...(limit !== undefined ? { limit } : {}),
        },
      },
    };
  }
  if (name === TOOL_CLAUDIAN_WRITE_MEMORY) {
    const { text, section } = record;
    if (typeof text !== 'string' || text.trim() === '') {
      return { ok: false, error: '"text" must be a non-empty string.' };
    }
    if (section !== undefined && section !== null && typeof section !== 'string') {
      return { ok: false, error: '"section" must be a string.' };
    }
    return {
      ok: true,
      call: {
        tool: name,
        args: {
          text: text.trim(),
          ...(typeof section === 'string' && section.trim() ? { section: section.trim() } : {}),
        },
      },
    };
  }
  if (name === TOOL_CLAUDIAN_READ_SOURCE) {
    const { sourceId } = record;
    if (typeof sourceId !== 'string' || sourceId.trim() === '') {
      return { ok: false, error: '"sourceId" must be a non-empty string.' };
    }
    return {
      ok: true,
      call: {
        tool: name,
        args: { sourceId: sourceId.trim() },
      },
    };
  }
  if (name === TOOL_CLAUDIAN_SEARCH_KNOWLEDGE) {
    const { query, pipeline, topK } = record;
    if (typeof query !== 'string' || query.trim() === '') {
      return { ok: false, error: '"query" must be a non-empty string.' };
    }
    if (pipeline !== undefined && pipeline !== null && typeof pipeline !== 'string') {
      return { ok: false, error: '"pipeline" must be a string.' };
    }
    if (topK !== undefined && topK !== null && (typeof topK !== 'number' || !Number.isInteger(topK) || topK < 1 || topK > 20)) {
      return { ok: false, error: '"topK" must be an integer from 1 to 20.' };
    }
    return {
      ok: true,
      call: {
        tool: name,
        args: {
          query: query.trim(),
          ...(typeof pipeline === 'string' && pipeline.trim() ? { pipeline: pipeline.trim() } : {}),
          ...(typeof topK === 'number' ? { topK } : {}),
        },
      },
    };
  }

  const mode = record.mode ?? 'queue';
  if (mode !== 'queue' && mode !== 'steer' && mode !== 'interrupt') {
    return { ok: false, error: '"mode" must be "queue", "steer" or "interrupt".' };
  }
  const sendArgs: { -readonly [K in keyof SessionToolSendMessageArgs]: SessionToolSendMessageArgs[K] } = {};
  for (const key of ['sessionId', 'text', 'provider', 'model', 'reasoning', 'projectId'] as const) {
    const value = record[key];
    if ((value === undefined || value === null) && (key !== 'text' || mode === 'interrupt')) continue;
    if (typeof value !== 'string' || value.trim() === '') {
      return { ok: false, error: `"${key}" must be a non-empty string.` };
    }
    sendArgs[key] = value;
  }
  if (mode !== 'queue') {
    if (sendArgs.sessionId === undefined) return { ok: false, error: '"steer" and "interrupt" need "sessionId".' };
    sendArgs.mode = mode;
  }
  const switches = sendArgs.model !== undefined || sendArgs.reasoning !== undefined;
  if (mode === 'steer' && switches) {
    return { ok: false, error: '"model" and "reasoning" cannot be used with "steer"; the running turn keeps its own.' };
  }
  if (sendArgs.text === undefined && switches) {
    return { ok: false, error: '"model" and "reasoning" need "text".' };
  }
  if (sendArgs.sessionId !== undefined && sendArgs.provider !== undefined) {
    return { ok: false, error: '"provider" applies only when "sessionId" is omitted.' };
  }
  if (sendArgs.sessionId !== undefined && sendArgs.projectId !== undefined) {
    return { ok: false, error: '"projectId" applies only when "sessionId" is omitted.' };
  }
  if (sendArgs.provider !== undefined && sendArgs.model === undefined) {
    return { ok: false, error: '"provider" requires "model".' };
  }
  return { ok: true, call: { tool: name, args: sendArgs } };
}
