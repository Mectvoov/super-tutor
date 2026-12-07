import { describe, expect, it } from 'vitest';

import { patchCanvas } from '@/features/ecosystem/CanvasIntegration';

describe('Canvas integration', () => {
  it('moves a targeted node and preserves other nodes and extension fields', () => {
    const nodes = [{ id: 'a', type: 'text', text: 'A', x: 0, y: 0, width: 200, height: 80, custom: true },
      { id: 'b', type: 'text', text: 'B', x: 0, y: 0, width: 200, height: 80 }];
    const result = patchCanvas({ nodes, edges: [], custom: 'keep' }, [{ action: 'move', id: 'a', x: 500, y: 20 }], () => true);
    expect(result).toEqual({ nodes: [{ ...nodes[0], x: 500, y: 20 }, nodes[1]], edges: [], custom: 'keep' });
  });
});

it('preserves linked note contents by producing only a file reference', () => {
  const scene = patchCanvas({}, [{ action: 'add', id: 'note', x: 40, y: 20, file: 'Learning/example.md' }], path => path === 'Learning/example.md');
  expect(scene.nodes?.[0]).toMatchObject({ type: 'file', file: 'Learning/example.md' });
  expect(scene.nodes?.[0]).not.toHaveProperty('text');
});
