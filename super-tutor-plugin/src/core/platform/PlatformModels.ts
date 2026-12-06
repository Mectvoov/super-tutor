/**
 * Pure DTO models for Phase 6 (Productivity, Collaboration & Platform):
 * Calendar, Task Board, Learning Analytics, Partners & Profiles,
 * all 16 DeepTutor Messaging Channels, CLI/URI extensions, Backup/Recovery, and Doctor diagnostics.
 */

// 6.1 Calendar & Learning Plans
export type CalendarViewMode = 'day' | 'week' | 'month';
export type RecurrenceFrequency = 'none' | 'daily' | 'weekly' | 'monthly';

export interface CalendarEvent {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly startIso: string;
  readonly endIso: string;
  readonly allDay: boolean;
  readonly recurrence: RecurrenceFrequency;
  readonly recurrenceCount?: number;
  readonly linkedTopicId?: string;
  readonly linkedTaskId?: string;
  readonly updatedAt: string;
}

export interface ProjectedCalendarItem {
  readonly id: string;
  readonly title: string;
  readonly startIso: string;
  readonly endIso: string;
  readonly source: 'manual' | 'mastery_srs' | 'practice_sm2' | 'note_flashcard' | 'task_deadline';
  readonly linkedId?: string;
}

export interface LearningPlanRecord {
  readonly id: string;
  readonly title: string;
  readonly topicIds: readonly string[];
  readonly targetHoursPerWeek: number;
  readonly startDate: string;
  readonly endDate?: string;
  readonly active: boolean;
  readonly updatedAt: string;
}

// 6.2 Task Board (Kanban)
export const TASK_STATUSES = ['todo', 'in_progress', 'review', 'done'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export type TaskPriority = 'low' | 'medium' | 'high' | 'urgent';

export interface TaskHistoryRecord {
  readonly timestamp: string;
  readonly fromStatus: TaskStatus;
  readonly toStatus: TaskStatus;
  readonly note?: string;
}

export interface TaskBoardItem {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly status: TaskStatus;
  readonly priority: TaskPriority;
  readonly dueIso?: string;
  readonly linkedTopicId?: string;
  readonly linkedKpId?: string;
  readonly history: readonly TaskHistoryRecord[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

// 6.3 Learning Analytics (computed strictly from real persisted evidence)
export interface LearningAnalyticsSnapshot {
  readonly generatedAt: string;
  readonly totalTopics: number;
  readonly totalObjectives: number;
  readonly masteredObjectives: number;
  readonly averageMasteryScore: number;
  readonly totalAttempts: number;
  readonly attemptAccuracy: number;
  readonly errorBreakdown: Readonly<Record<'structural' | 'deviation' | 'application' | 'metacognitive', number>>;
  readonly srsSummary: {
    readonly masteryPathDue: number;
    readonly practiceSm2Due: number;
    readonly practiceSm2TotalReviews: number;
    readonly noteFlashcardsDue: number;
    readonly noteFlashcardsTotal: number;
  };
  readonly readingSummary: {
    readonly totalItems: number;
    readonly completedItems: number;
    readonly totalMinutesSpent: number;
    readonly totalHighlights: number;
  };
  readonly journalEntryCount: number;
  readonly recentActivityByDate: Readonly<Record<string, number>>;
}

// 6.4 Partners & Multi-User Learner Profiles
export interface PartnerProfileRecord {
  readonly id: string;
  readonly name: string;
  readonly persona: string;
  readonly subagentId: string;
  readonly memorySlot: string;
  readonly active: boolean;
  readonly updatedAt: string;
}

export interface PartnerMessageRecord {
  readonly id: string;
  readonly partnerId: string;
  readonly role: 'user' | 'partner';
  readonly text: string;
  readonly timestamp: string;
}

export interface LearnerProfileRecord {
  readonly id: string;
  readonly displayName: string;
  readonly storagePrefix: string;
  readonly active: boolean;
  readonly createdAt: string;
}

export interface SessionHandoffBundle {
  readonly version: 1;
  readonly profileId: string;
  readonly exportedAt: string;
  readonly conversationId: string;
  readonly summary: string;
  readonly activeTopicIds: readonly string[];
}

// 6.5 All 16 DeepTutor Messaging Channels (verified from deeptutor/partners/channels/)
export const MESSAGING_CHANNEL_IDS = [
  'dingtalk',
  'discord',
  'email',
  'feishu',
  'matrix',
  'mattermost',
  'mochat',
  'msteams',
  'napcat',
  'qq',
  'slack',
  'telegram',
  'wecom',
  'weixin',
  'whatsapp',
  'zulip',
] as const;

export type MessagingChannelId = (typeof MESSAGING_CHANNEL_IDS)[number];

export interface ChannelBridgeConfig {
  readonly channelId: MessagingChannelId;
  readonly bridgeEndpointUrl: string;
  readonly apiKey?: string;
  readonly authorizedByUser: boolean;
  readonly enabled: boolean;
  readonly defaultPartnerId?: string;
}

export interface ChannelStatusRecord {
  readonly channelId: MessagingChannelId;
  readonly enabled: boolean;
  readonly authorizedByUser: boolean;
  readonly connected: boolean;
  readonly mode: 'unconfigured' | 'bridge_configured';
  readonly healthStatus: 'unconfigured' | 'unknown' | 'healthy' | 'unhealthy';
  readonly lastCheckedAt?: string;
  readonly lastError?: string;
}

export interface SidecarHealthCheckResult {
  readonly ok: boolean;
  readonly statusCode?: number;
  readonly latencyMs: number;
  readonly error?: string;
}

export interface ChannelMessagePayload {
  readonly channelId: MessagingChannelId;
  readonly externalChatId: string;
  readonly senderId: string;
  readonly text: string;
  readonly attachments?: readonly { readonly name: string; readonly mimeType: string; readonly url?: string }[];
  readonly timestamp: string;
}

// 6.6 External CLI App Registration
export interface ExternalCliAppRecord {
  readonly id: string;
  readonly name: string;
  readonly command: string;
  readonly description: string;
  readonly enabled: boolean;
}

// 6.8 Storage, Backup & Migration
export interface BackupSnapshotManifest {
  readonly backupId: string;
  readonly schemaVersion: number;
  readonly createdAt: string;
  readonly fileCount: number;
  readonly totalBytes: number;
  readonly checksumHex: string;
  readonly files: Readonly<Record<string, string>>;
}

export interface RestoreCredentialRequirement {
  readonly path: string;
  readonly field: string;
}

export interface RestoreResult {
  readonly restoredCount: number;
  readonly credentialsRequiringReauthorization: readonly RestoreCredentialRequirement[];
}

export interface RestorePreviewReport {
  readonly backupId: string;
  readonly schemaVersion: number;
  readonly checksumValid: boolean;
  readonly filesToCreate: readonly string[];
  readonly filesToOverwrite: readonly string[];
  readonly integrityErrors: readonly string[];
  readonly credentialsRequiringReauthorization: readonly RestoreCredentialRequirement[];
}

// 6.9 Diagnostics & Doctor
export interface DoctorCheckItem {
  readonly id: string;
  readonly category: 'storage' | 'providers' | 'security' | 'modules' | 'sidecars';
  readonly status: 'pass' | 'warn' | 'fail';
  readonly message: string;
}

export interface DoctorReport {
  readonly generatedAt: string;
  readonly overallStatus: 'healthy' | 'degraded' | 'unhealthy';
  readonly checks: readonly DoctorCheckItem[];
}
