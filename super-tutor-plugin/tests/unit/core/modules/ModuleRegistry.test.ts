import { describe, expect, it } from 'vitest';

import { ModuleRegistry, ModuleRegistryError } from '@/core/modules/ModuleRegistry';

describe('ModuleRegistry', () => {
  it('validates topological order and propagates disabled dependencies', () => {
    const registry = new ModuleRegistry();
    registry.register({
      id: 'core',
      name: 'Core',
      description: 'Base runtime',
      capabilities: ['chat'],
      tools: ['ask_user'],
    });
    registry.register({
      id: 'knowledge',
      name: 'Knowledge',
      description: 'Vault retrieval',
      requires: ['core'],
      capabilities: ['vault_rag'],
      tools: ['vault_search'],
    });
    registry.register({
      id: 'mastery',
      name: 'Mastery',
      description: 'Learning engine',
      requires: ['knowledge'],
      capabilities: ['mastery_path'],
      tools: ['mastery_quiz'],
    });

    expect(registry.validateDependencyGraph()).toEqual(['core', 'knowledge', 'mastery']);
    expect(registry.isModuleReady('mastery')).toBe(true);
    expect(registry.isCapabilityActive('mastery_path')).toBe(true);
    expect(registry.isToolActive('mastery_quiz')).toBe(true);

    registry.setEnabled('knowledge', false);
    expect(registry.getStatus('knowledge').readiness).toEqual({ status: 'disabled' });
    expect(registry.getStatus('mastery').readiness).toEqual({
      status: 'blocked',
      missingDependencies: [],
      disabledDependencies: ['knowledge'],
    });
    expect(registry.isCapabilityActive('mastery_path')).toBe(false);
    expect(registry.isToolActive('mastery_quiz')).toBe(false);
  });

  it('rejects duplicate module, capability, and tool ownership', () => {
    const registry = new ModuleRegistry();
    registry.register({
      id: 'memory',
      name: 'Memory',
      description: 'L1-L3 memory',
      capabilities: ['memory'],
      tools: ['read_memory'],
    });

    expect(() =>
      registry.register({
        id: 'memory',
        name: 'Dup',
        description: 'Duplicate id',
      }),
    ).toThrow(ModuleRegistryError);

    expect(() =>
      registry.register({
        id: 'other-cap',
        name: 'Other Cap',
        description: 'Duplicate capability',
        capabilities: ['memory'],
      }),
    ).toThrow(/already owned by module "memory"/);

    expect(() =>
      registry.register({
        id: 'other-tool',
        name: 'Other Tool',
        description: 'Duplicate tool',
        tools: ['read_memory'],
      }),
    ).toThrow(/already owned by module "memory"/);
  });

  it('detects cyclic dependencies and unavailable runtime checks', () => {
    const cyclic = new ModuleRegistry();
    cyclic.register({ id: 'a', name: 'A', description: 'A', requires: ['b'] });
    cyclic.register({ id: 'b', name: 'B', description: 'B', requires: ['a'] });
    expect(() => cyclic.validateDependencyGraph()).toThrow(/Cyclic module dependency/);

    const sidecar = new ModuleRegistry();
    sidecar.register({
      id: 'manim',
      name: 'Math Animator',
      description: 'Manim sidecar',
      availabilityCheck: () => ({ available: false, reason: 'Sidecar offline' }),
    });
    sidecar.register({
      id: 'math-lessons',
      name: 'Math Lessons',
      description: 'Depends on Manim',
      requires: ['manim'],
    });

    expect(sidecar.getStatus('manim').readiness).toEqual({
      status: 'unavailable',
      reason: 'Sidecar offline',
    });
    expect(sidecar.getStatus('math-lessons').readiness).toEqual({
      status: 'unavailable',
      reason: 'Dependency "manim" unavailable: Sidecar offline',
    });
  });
});
