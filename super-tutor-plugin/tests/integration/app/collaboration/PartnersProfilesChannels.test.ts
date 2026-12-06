import { describe, expect, it, vi } from 'vitest';

import { PartnersAndProfilesService } from '@/app/collaboration/PartnersAndProfilesService';
import type { MemoryFileAdapter } from '@/app/memory/MemoryTraceStore';
import { MESSAGING_CHANNEL_IDS } from '@/core/platform/PlatformModels';

function createMemAdapter(): MemoryFileAdapter {
  const files = new Map<string, string>();
  return {
    exists: async (p) => files.has(p),
    read: async (p) => files.get(p) ?? '',
    write: async (p, c) => { files.set(p, c); },
    mkdir: async () => undefined,
  };
}

describe('Phase 6.4 Partners & Profiles + Phase 6.5 All 16 Messaging Channels', () => {
  it('manages persistent partners, isolated multi-user profiles, session handoff, and all 16 authorization-gated channels', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, text: async () => '{"ok":true}' }));
    const svc = new PartnersAndProfilesService(createMemAdapter(), undefined, undefined, fetchMock);

    // 6.4 Partners & Multi-user Profiles
    await svc.upsertPartner({
      id: 'socratic',
      name: 'Socrates',
      persona: 'Asks probing conceptual questions',
      subagentId: 'sub-socrates',
    });
    const reply = await svc.sendPartnerMessage('socratic', 'Explain eigenvalues');
    expect(reply.role).toBe('partner');
    expect(svc.listPartnerConversation('socratic')).toHaveLength(2);

    await svc.createLearnerProfile('alice', 'Alice');
    const switched = await svc.switchLearnerProfile('alice');
    expect(switched.storagePrefix).toBe('.super-tutor/profiles/alice');
    expect(svc.getActiveProfile().id).toBe('alice');

    const handoff = svc.exportSessionHandoff({
      conversationId: 'conv-1',
      summary: 'Finished Ch.1',
      activeTopicIds: ['linalg'],
    });
    expect(handoff.profileId).toBe('alice');

    // 6.5 All 16 DeepTutor channels registered & unconfigured by default
    const channels = svc.listChannels();
    expect(channels.map(c => c.channelId)).toEqual([...MESSAGING_CHANNEL_IDS]);
    expect(channels).toHaveLength(16);
    expect(channels.every(c => !c.enabled && !c.connected)).toBe(true);

    // Enabling without explicit user authorization is rejected
    await expect(svc.configureChannel({
      channelId: 'telegram',
      bridgeEndpointUrl: 'http://127.0.0.1:8888/telegram',
      authorizedByUser: false,
      enabled: true,
    })).rejects.toThrow(/authorization/i);

    await svc.configureChannel({
      channelId: 'telegram',
      bridgeEndpointUrl: 'http://127.0.0.1:8888/telegram',
      authorizedByUser: true,
      enabled: true,
      defaultPartnerId: 'socratic',
    });
    const inbound = await svc.handleInboundChannelMessage({
      channelId: 'telegram',
      externalChatId: 'chat-99',
      senderId: 'user-1',
      text: 'Quiz me on Chapter 2',
      attachments: [{ name: 'notes.pdf', mimeType: 'application/pdf' }],
      timestamp: new Date().toISOString(),
    });
    expect(inbound.handled).toBe(true);
    expect(inbound.replyText).toContain('notes.pdf');

    const outbound = await svc.sendOutboundChannelMessage('telegram', 'chat-99', 'Here is your quiz!');
    expect(outbound.sent).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
