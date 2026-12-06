export type ModuleReadinessState =
  | { status: 'ready' }
  | { status: 'disabled' }
  | { status: 'blocked'; missingDependencies: readonly string[]; disabledDependencies: readonly string[] }
  | { status: 'unavailable'; reason: string };

export interface ModuleManifest {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly requires?: readonly string[];
  readonly capabilities?: readonly string[];
  readonly tools?: readonly string[];
  readonly defaultEnabled?: boolean;
  readonly availabilityCheck?: () => { available: boolean; reason?: string };
}

export interface ModuleStatusSnapshot {
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly readiness: ModuleReadinessState;
  readonly requires: readonly string[];
  readonly capabilities: readonly string[];
  readonly tools: readonly string[];
}

export class ModuleRegistryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ModuleRegistryError';
  }
}

export class ModuleRegistry {
  private readonly manifests = new Map<string, ModuleManifest>();
  private readonly enabledIds = new Set<string>();
  private readonly capabilityOwners = new Map<string, string>();
  private readonly toolOwners = new Map<string, string>();

  register(manifest: ModuleManifest): void {
    if (!manifest.id.trim()) {
      throw new ModuleRegistryError('Module id must be non-empty.');
    }
    if (this.manifests.has(manifest.id)) {
      throw new ModuleRegistryError(`Duplicate module id: ${manifest.id}`);
    }

    const capabilities = manifest.capabilities ?? [];
    for (const capabilityId of capabilities) {
      const existingOwner = this.capabilityOwners.get(capabilityId);
      if (existingOwner) {
        throw new ModuleRegistryError(
          `Capability "${capabilityId}" is already owned by module "${existingOwner}".`,
        );
      }
    }

    const tools = manifest.tools ?? [];
    for (const toolName of tools) {
      const existingOwner = this.toolOwners.get(toolName);
      if (existingOwner) {
        throw new ModuleRegistryError(
          `Tool "${toolName}" is already owned by module "${existingOwner}".`,
        );
      }
    }

    this.manifests.set(manifest.id, manifest);
    for (const capabilityId of capabilities) {
      this.capabilityOwners.set(capabilityId, manifest.id);
    }
    for (const toolName of tools) {
      this.toolOwners.set(toolName, manifest.id);
    }
    if (manifest.defaultEnabled !== false) {
      this.enabledIds.add(manifest.id);
    }
  }

  validateDependencyGraph(): readonly string[] {
    const visited = new Set<string>();
    const visiting = new Set<string>();
    const order: string[] = [];

    const visit = (id: string, trail: string[]): void => {
      if (visited.has(id)) return;
      if (visiting.has(id)) {
        const cycleStart = trail.indexOf(id);
        const cycle = [...trail.slice(cycleStart), id].join(' -> ');
        throw new ModuleRegistryError(`Cyclic module dependency detected: ${cycle}`);
      }
      const manifest = this.manifests.get(id);
      if (!manifest) {
        throw new ModuleRegistryError(`Missing module dependency: ${id}`);
      }

      visiting.add(id);
      for (const depId of manifest.requires ?? []) {
        if (!this.manifests.has(depId)) {
          throw new ModuleRegistryError(
            `Module "${id}" requires unknown module "${depId}".`,
          );
        }
        visit(depId, [...trail, id]);
      }
      visiting.delete(id);
      visited.add(id);
      order.push(id);
    };

    for (const id of this.manifests.keys()) {
      visit(id, []);
    }

    return order;
  }

  setEnabled(id: string, enabled: boolean): void {
    if (!this.manifests.has(id)) {
      throw new ModuleRegistryError(`Unknown module id: ${id}`);
    }
    if (enabled) {
      this.enabledIds.add(id);
    } else {
      this.enabledIds.delete(id);
    }
  }

  isModuleReady(id: string): boolean {
    return this.getStatus(id).readiness.status === 'ready';
  }

  isCapabilityActive(capabilityId: string): boolean {
    const ownerId = this.capabilityOwners.get(capabilityId);
    if (!ownerId) return false;
    return this.isModuleReady(ownerId);
  }

  isToolActive(toolName: string): boolean {
    const ownerId = this.toolOwners.get(toolName);
    if (!ownerId) return false;
    return this.isModuleReady(ownerId);
  }

  getStatus(id: string): ModuleStatusSnapshot {
    const manifest = this.manifests.get(id);
    if (!manifest) {
      throw new ModuleRegistryError(`Unknown module id: ${id}`);
    }
    const cache = new Map<string, ModuleReadinessState>();
    const readiness = this.resolveReadiness(id, cache, new Set());
    return {
      id: manifest.id,
      name: manifest.name,
      enabled: this.enabledIds.has(manifest.id),
      readiness,
      requires: manifest.requires ?? [],
      capabilities: manifest.capabilities ?? [],
      tools: manifest.tools ?? [],
    };
  }

  listStatuses(): readonly ModuleStatusSnapshot[] {
    const orderedIds = this.validateDependencyGraph();
    const cache = new Map<string, ModuleReadinessState>();
    return orderedIds.map((id) => {
      const manifest = this.manifests.get(id)!;
      return {
        id: manifest.id,
        name: manifest.name,
        enabled: this.enabledIds.has(id),
        readiness: this.resolveReadiness(id, cache, new Set()),
        requires: manifest.requires ?? [],
        capabilities: manifest.capabilities ?? [],
        tools: manifest.tools ?? [],
      };
    });
  }

  private resolveReadiness(
    id: string,
    cache: Map<string, ModuleReadinessState>,
    stack: Set<string>,
  ): ModuleReadinessState {
    const cached = cache.get(id);
    if (cached) return cached;
    if (stack.has(id)) {
      return { status: 'unavailable', reason: `Cyclic dependency involving "${id}"` };
    }

    const manifest = this.manifests.get(id);
    if (!manifest) {
      return { status: 'unavailable', reason: `Unknown module "${id}"` };
    }
    if (!this.enabledIds.has(id)) {
      const state: ModuleReadinessState = { status: 'disabled' };
      cache.set(id, state);
      return state;
    }

    stack.add(id);
    const missingDependencies: string[] = [];
    const disabledDependencies: string[] = [];
    let unavailableDepReason: string | null = null;

    for (const depId of manifest.requires ?? []) {
      if (!this.manifests.has(depId)) {
        missingDependencies.push(depId);
        continue;
      }
      const depState = this.resolveReadiness(depId, cache, stack);
      if (depState.status === 'disabled') {
        disabledDependencies.push(depId);
      } else if (depState.status === 'blocked') {
        missingDependencies.push(...depState.missingDependencies);
        disabledDependencies.push(...depState.disabledDependencies);
      } else if (depState.status === 'unavailable') {
        unavailableDepReason = `Dependency "${depId}" unavailable: ${depState.reason}`;
      }
    }
    stack.delete(id);

    let state: ModuleReadinessState;
    if (missingDependencies.length > 0 || disabledDependencies.length > 0) {
      state = {
        status: 'blocked',
        missingDependencies: [...new Set(missingDependencies)],
        disabledDependencies: [...new Set(disabledDependencies)],
      };
    } else if (unavailableDepReason) {
      state = { status: 'unavailable', reason: unavailableDepReason };
    } else if (manifest.availabilityCheck) {
      const result = manifest.availabilityCheck();
      state = result.available
        ? { status: 'ready' }
        : { status: 'unavailable', reason: result.reason ?? 'Availability check failed' };
    } else {
      state = { status: 'ready' };
    }

    cache.set(id, state);
    return state;
  }
}
