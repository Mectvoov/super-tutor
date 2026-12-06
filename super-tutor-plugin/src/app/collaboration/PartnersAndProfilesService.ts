import type { SubagentDelegationService } from '@/app/agents/SubagentDelegationService';
import type { FetchLike } from '@/app/knowledge/DocumentParserService';
import type { MemoryFileAdapter, MemoryTraceStore } from '@/app/memory/MemoryTraceStore';
import {
  type ChannelBridgeConfig,
  type ChannelMessagePayload,
  type ChannelStatusRecord,
  type LearnerProfileRecord,
  MESSAGING_CHANNEL_IDS,
  type MessagingChannelId,
  type PartnerMessageRecord,
  type PartnerProfileRecord,
  type SessionHandoffBundle,
} from '@/core/platform/PlatformModels';

const DEFAULT_PLATFORM_ROOT = '.super-tutor/platform';

/**
 * Phase 6.4 (Persistent AI Learning Partners, Personas, Partner Memory, Multi-User Learner
 * Profiles, Session Handoff) + Phase 6.5 (All 16 DeepTutor External Messaging Channels via
 * opt-in explicitly authorized HTTP bridge adapters).
 */
export class PartnersAndProfilesService {
  private readonly root: string;
  private readonly partners = new Map<string, PartnerProfileRecord>();
  private readonly conversations = new Map<string, PartnerMessageRecord[]>();
  private readonly profiles = new Map<string, LearnerProfileRecord>();
  private readonly channels = new Map<MessagingChannelId, ChannelBridgeConfig>();
  private readonly channelHealth = new Map<
    MessagingChannelId,
    { readonly healthy: boolean; readonly checkedAt: string; readonly error?: string }
  >();
  private activeProfileId = 'default';

  constructor(
    private readonly adapter: MemoryFileAdapter,
    private readonly subagentDelegation?: SubagentDelegationService,
    private readonly traceStore?: MemoryTraceStore,
    private readonly fetchImpl?: FetchLike,
    root: string = DEFAULT_PLATFORM_ROOT,
  ) {
    this.root = root.replace(/\/+$/, '');
    this.profiles.set('default', {
      id: 'default',
      displayName: 'Default learner',
      storagePrefix: '.super-tutor/profiles/default',
      active: true,
      createdAt: new Date().toISOString(),
    });
  }

  async load(): Promise<void> {
    const path = `${this.root}/collaboration.json`;
    if (!(await this.adapter.exists(path))) return;
    try {
      const parsed = JSON.parse(await this.adapter.read(path)) as {
        partners?: PartnerProfileRecord[];
        conversations?: Readonly<Record<string, PartnerMessageRecord[]>>;
        profiles?: LearnerProfileRecord[];
        activeProfileId?: string;
        channels?: ChannelBridgeConfig[];
      };
      this.partners.clear();
      this.conversations.clear();
      this.channels.clear();
      for (const p of parsed.partners ?? []) this.partners.set(p.id, p);
      for (const [k, v] of Object.entries(parsed.conversations ?? {})) this.conversations.set(k, v);
      if (parsed.profiles && parsed.profiles.length > 0) {
        this.profiles.clear();
        for (const prof of parsed.profiles) this.profiles.set(prof.id, prof);
      }
      if (parsed.activeProfileId && this.profiles.has(parsed.activeProfileId)) {
        this.activeProfileId = parsed.activeProfileId;
      }
      for (const ch of parsed.channels ?? []) this.channels.set(ch.channelId, ch);
    } catch {
      // Keep clean state
    }
  }

  // ── 6.4 Persistent AI Learning Partners & Multi-User Profiles ──────────────

  async upsertPartner(input: {
    readonly id: string;
    readonly name: string;
    readonly persona: string;
    readonly subagentId: string;
    readonly active?: boolean;
  }): Promise<PartnerProfileRecord> {
    const partner: PartnerProfileRecord = {
      id: input.id.trim(),
      name: input.name.trim() || input.id,
      persona: input.persona.trim(),
      subagentId: input.subagentId.trim(),
      memorySlot: `partner:${input.id.trim()}`,
      active: input.active ?? true,
      updatedAt: new Date().toISOString(),
    };
    this.partners.set(partner.id, partner);
    await this.persist();
    return partner;
  }

  listPartners(): PartnerProfileRecord[] {
    return [...this.partners.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  async sendPartnerMessage(
    partnerId: string,
    userText: string,
    signal?: AbortSignal,
  ): Promise<PartnerMessageRecord> {
    const partner = this.partners.get(partnerId);
    if (!partner) throw new Error(`Partner "${partnerId}" not found.`);
    const history = this.conversations.get(partnerId) ?? [];
    const now = new Date().toISOString();
    history.push({
      id: `pm_${Date.now()}_u`,
      partnerId,
      role: 'user',
      text: userText,
      timestamp: now,
    });

    let replyText = `[${partner.name}] (${partner.persona}): Received "${userText.slice(0, 120)}"`;
    if (this.subagentDelegation) {
      const delegated = await this.subagentDelegation.handoff({
        parentConversationId: `partner-chat:${partnerId}`,
        subagentId: partner.subagentId,
        prompt: userText,
        contextSummary: `Partner persona: ${partner.persona}`,
        signal,
      });
      if (delegated.text) replyText = delegated.text;
    }

    const reply: PartnerMessageRecord = {
      id: `pm_${Date.now()}_p`,
      partnerId,
      role: 'partner',
      text: replyText,
      timestamp: new Date().toISOString(),
    };
    history.push(reply);
    this.conversations.set(partnerId, history);
    await this.persist();

    if (this.traceStore) {
      await this.traceStore.appendTrace({
        surface: 'partner',
        kind: 'partner:message',
        entityId: partnerId,
        summary: `${partner.name}: ${userText.slice(0, 160)}`,
      });
    }
    return reply;
  }

  listPartnerConversation(partnerId: string): readonly PartnerMessageRecord[] {
    return this.conversations.get(partnerId) ?? [];
  }

  async createLearnerProfile(id: string, displayName: string): Promise<LearnerProfileRecord> {
    const cleanId = id.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
    if (!cleanId) throw new Error('Profile ID cannot be empty.');
    const profile: LearnerProfileRecord = {
      id: cleanId,
      displayName: displayName.trim() || cleanId,
      storagePrefix: `.super-tutor/profiles/${cleanId}`,
      active: false,
      createdAt: new Date().toISOString(),
    };
    this.profiles.set(cleanId, profile);
    await this.persist();
    return profile;
  }

  async switchLearnerProfile(profileId: string): Promise<LearnerProfileRecord> {
    if (!this.profiles.has(profileId)) {
      throw new Error(`Learner profile "${profileId}" not found.`);
    }
    this.activeProfileId = profileId;
    for (const [id, prof] of this.profiles.entries()) {
      this.profiles.set(id, { ...prof, active: id === profileId });
    }
    await this.persist();
    return this.profiles.get(profileId)!;
  }

  getActiveProfile(): LearnerProfileRecord {
    return this.profiles.get(this.activeProfileId)!;
  }

  listLearnerProfiles(): LearnerProfileRecord[] {
    return [...this.profiles.values()];
  }

  exportSessionHandoff(input: {
    readonly conversationId: string;
    readonly summary: string;
    readonly activeTopicIds: readonly string[];
  }): SessionHandoffBundle {
    return {
      version: 1,
      profileId: this.activeProfileId,
      exportedAt: new Date().toISOString(),
      conversationId: input.conversationId,
      summary: input.summary,
      activeTopicIds: [...input.activeTopicIds],
    };
  }

  // ── 6.5 All 16 External Messaging Channels ─────────────────────────────────

  listChannels(): ChannelStatusRecord[] {
    return MESSAGING_CHANNEL_IDS.map((channelId) => {
      const cfg = this.channels.get(channelId);
      const configured = Boolean(cfg?.bridgeEndpointUrl.trim());
      const health = this.channelHealth.get(channelId);
      const healthStatus: ChannelStatusRecord['healthStatus'] = !configured
        ? 'unconfigured'
        : !health
          ? 'unknown'
          : health.healthy
            ? 'healthy'
            : 'unhealthy';
      return {
        channelId,
        enabled: Boolean(cfg?.enabled),
        authorizedByUser: Boolean(cfg?.authorizedByUser),
        connected: Boolean(cfg?.enabled && cfg?.authorizedByUser && configured && health?.healthy === true),
        mode: configured ? 'bridge_configured' : 'unconfigured',
        healthStatus,
        ...(health?.checkedAt ? { lastCheckedAt: health.checkedAt } : {}),
        ...(health?.error ? { lastError: health.error } : {}),
      };
    });
  }

  async configureChannel(config: ChannelBridgeConfig): Promise<ChannelStatusRecord> {
    if (config.enabled && !config.authorizedByUser) {
      throw new Error(`Channel "${config.channelId}" cannot be enabled without explicit user authorization.`);
    }
    this.channels.set(config.channelId, config);
    // Reset cached health whenever configuration changes until actively probed
    this.channelHealth.delete(config.channelId);
    await this.persist();
    return this.listChannels().find(c => c.channelId === config.channelId)!;
  }

  /**
   * Actively probes a configured channel bridge `/health` endpoint instead of
   * inferring connectivity from static configuration (closes G-16).
   */
  async probeChannelHealth(
    channelId: MessagingChannelId,
    signal?: AbortSignal,
  ): Promise<ChannelStatusRecord> {
    const cfg = this.channels.get(channelId);
    const now = new Date().toISOString();
    if (!cfg || !cfg.bridgeEndpointUrl.trim()) {
      this.channelHealth.delete(channelId);
      return this.listChannels().find(c => c.channelId === channelId)!;
    }
    const fetcher = this.fetchImpl ?? (typeof window !== 'undefined' && typeof window.fetch === 'function'
      ? window.fetch.bind(window)
      : undefined);
    if (!fetcher) {
      this.channelHealth.set(channelId, {
        healthy: false,
        checkedAt: now,
        error: 'No HTTP fetch implementation available.',
      });
      return this.listChannels().find(c => c.channelId === channelId)!;
    }
    const base = cfg.bridgeEndpointUrl.trim().replace(/\/+$/, '');
    const healthUrl = base.endsWith('/health') ? base : `${base}/health`;
    try {
      const response = await fetcher(healthUrl, {
        method: 'GET',
        headers: cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {},
        signal,
      });
      if (!response.ok) {
        this.channelHealth.set(channelId, {
          healthy: false,
          checkedAt: now,
          error: `Bridge health endpoint returned HTTP ${response.status}.`,
        });
      } else {
        this.channelHealth.set(channelId, { healthy: true, checkedAt: now });
      }
    } catch (error) {
      this.channelHealth.set(channelId, {
        healthy: false,
        checkedAt: now,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return this.listChannels().find(c => c.channelId === channelId)!;
  }

  async handleInboundChannelMessage(
    payload: ChannelMessagePayload,
    signal?: AbortSignal,
  ): Promise<{ readonly handled: boolean; readonly replyText?: string; readonly error?: string }> {
    const cfg = this.channels.get(payload.channelId);
    if (!cfg?.enabled || !cfg.authorizedByUser) {
      return { handled: false, error: `Channel "${payload.channelId}" is not enabled or authorized.` };
    }
    const partnerId = cfg.defaultPartnerId ?? this.listPartners()[0]?.id;
    if (!partnerId) {
      return { handled: false, error: 'No partner configured to handle inbound channel messages.' };
    }
    const attachmentNote = payload.attachments && payload.attachments.length > 0
      ? `\n[Attachments: ${payload.attachments.map(a => a.name).join(', ')}]`
      : '';
    const reply = await this.sendPartnerMessage(
      partnerId,
      `[${payload.channelId}:${payload.senderId}] ${payload.text}${attachmentNote}`,
      signal,
    );
    return { handled: true, replyText: reply.text };
  }

  async sendOutboundChannelMessage(
    channelId: MessagingChannelId,
    externalChatId: string,
    text: string,
  ): Promise<{ readonly sent: boolean; readonly error?: string }> {
    const cfg = this.channels.get(channelId);
    if (!cfg?.enabled || !cfg.authorizedByUser || !cfg.bridgeEndpointUrl.trim()) {
      return { sent: false, error: `Channel "${channelId}" bridge is not authorized or configured.` };
    }
    const fetcher = this.fetchImpl ?? (typeof window !== 'undefined' && typeof window.fetch === 'function'
      ? window.fetch.bind(window)
      : undefined);
    if (!fetcher) return { sent: false, error: 'No HTTP fetch implementation available.' };
    const response = await fetcher(cfg.bridgeEndpointUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}),
      },
      body: JSON.stringify({ channelId, externalChatId, text }),
    });
    return response.ok
      ? { sent: true }
      : { sent: false, error: `Channel bridge returned HTTP ${response.status}.` };
  }

  private async persist(): Promise<void> {
    const path = `${this.root}/collaboration.json`;
    if (this.adapter.mkdir) {
      const parts = path.split('/');
      parts.pop();
      let cur = '';
      for (const p of parts) {
        cur = cur ? `${cur}/${p}` : p;
        if (!(await this.adapter.exists(cur))) await this.adapter.mkdir(cur);
      }
    }
    const convObj: Record<string, PartnerMessageRecord[]> = {};
    for (const [k, v] of this.conversations.entries()) convObj[k] = v;
    await this.adapter.write(path, JSON.stringify({
      version: 1,
      partners: [...this.partners.values()],
      conversations: convObj,
      profiles: [...this.profiles.values()],
      activeProfileId: this.activeProfileId,
      channels: [...this.channels.values()],
    }, null, 2));
  }
}
