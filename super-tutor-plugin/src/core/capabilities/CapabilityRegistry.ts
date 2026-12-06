export interface CapabilityTurnContext {
  readonly sessionId: string;
  readonly turnId: string;
  readonly activeCapabilityId: string | null;
  readonly selectedSources: readonly string[];
  readonly metadata: Readonly<Record<string, unknown>>;
}

export interface LoopExtension {
  readonly id: string;
  readonly ownedTools?: readonly string[];
  readonly rebindingTools?: readonly string[];
  readonly pauseLastTools?: readonly string[];
  systemBlock?(context: CapabilityTurnContext): string | null;
  runtimeSnapshot?(context: CapabilityTurnContext): { name: string; content: string } | null;
  preLoop?(context: CapabilityTurnContext): Promise<Record<string, unknown> | void> | Record<string, unknown> | void;
  preLoopSeed?(context: CapabilityTurnContext): string | null;
  augmentToolArgs?(
    toolName: string,
    sanitizedArgs: Record<string, unknown>,
    context: CapabilityTurnContext,
  ): Record<string, unknown>;
  finishInstruction?(context: CapabilityTurnContext): string | null;
  finalTextOverride?(draftText: string, context: CapabilityTurnContext): string | null;
}

export interface KnowledgeCapability extends LoopExtension {
  readonly kind: 'knowledge';
  readonly exclusiveTools: true;
  readonly coexistingTools?: readonly string[];
}

export type RegisteredCapability = LoopExtension | KnowledgeCapability;

export function isKnowledgeCapability(
  capability: RegisteredCapability,
): capability is KnowledgeCapability {
  return 'kind' in capability && capability.kind === 'knowledge' && capability.exclusiveTools === true;
}

/**
 * Strips model-supplied private arguments (prefixed with "_") so LLM output
 * cannot spoof host-injected scopes such as "_vaultPath" or "_workspaceDir".
 */
export function stripPrivateToolArgs(
  rawArgs: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rawArgs)) {
    if (key.startsWith('_')) continue;
    sanitized[key] = value;
  }
  return sanitized;
}

export interface ResolvedToolSurface {
  readonly activeTools: readonly string[];
  readonly rebindingTools: readonly string[];
  readonly pauseLastTools: readonly string[];
}

export class CapabilityRegistry {
  private readonly capabilities = new Map<string, RegisteredCapability>();

  register(capability: RegisteredCapability): void {
    if (!capability.id.trim()) {
      throw new Error('Capability id must be non-empty.');
    }
    if (this.capabilities.has(capability.id)) {
      throw new Error(`Duplicate capability id: ${capability.id}`);
    }
    this.capabilities.set(capability.id, capability);
  }

  get(id: string): RegisteredCapability | undefined {
    return this.capabilities.get(id);
  }

  list(): readonly RegisteredCapability[] {
    return [...this.capabilities.values()];
  }

  resolveToolSurface(
    baselineTools: readonly string[],
    activeExtensions: readonly RegisteredCapability[],
  ): ResolvedToolSurface {
    const exclusiveKnowledge = activeExtensions.filter(isKnowledgeCapability);
    const activeSet = new Set<string>();
    const rebindingSet = new Set<string>();
    const pauseLastSet = new Set<string>();

    if (exclusiveKnowledge.length > 0) {
      for (const cap of exclusiveKnowledge) {
        for (const tool of cap.ownedTools ?? []) activeSet.add(tool);
        for (const tool of cap.coexistingTools ?? []) activeSet.add(tool);
      }
      for (const ext of activeExtensions) {
        if (!isKnowledgeCapability(ext)) {
          for (const tool of ext.ownedTools ?? []) activeSet.add(tool);
        }
      }
    } else {
      for (const tool of baselineTools) activeSet.add(tool);
      for (const ext of activeExtensions) {
        for (const tool of ext.ownedTools ?? []) activeSet.add(tool);
      }
    }

    for (const ext of activeExtensions) {
      for (const tool of ext.rebindingTools ?? []) {
        if (activeSet.has(tool)) rebindingSet.add(tool);
      }
      for (const tool of ext.pauseLastTools ?? []) {
        if (activeSet.has(tool)) pauseLastSet.add(tool);
      }
    }

    return {
      activeTools: [...activeSet],
      rebindingTools: [...rebindingSet],
      pauseLastTools: [...pauseLastSet],
    };
  }

  prepareToolArgs(
    toolName: string,
    rawModelArgs: Readonly<Record<string, unknown>>,
    activeExtensions: readonly RegisteredCapability[],
    context: CapabilityTurnContext,
  ): Record<string, unknown> {
    let args = stripPrivateToolArgs(rawModelArgs);
    for (const ext of activeExtensions) {
      if (ext.augmentToolArgs) {
        args = ext.augmentToolArgs(toolName, args, context);
      }
    }
    return args;
  }
}
