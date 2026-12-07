import { describe, expect, it } from 'vitest';

import { gradeDeterministically } from '@/core/assessment/DeterministicGrader';
import { canApplySurfaceUpdate, decodeSurface, decodeSurfaceUpdate, descentPoints, reduceSurfaceState, stateAfterSurfaceUpdate, surfaceFences, updateBoard } from '@/core/interactive/SurfaceProtocol';
import { simulationMarkup } from '@/features/interactive/SurfaceSimulation';

describe('interactive surface protocol', () => {
  it('accepts only supported declarative payloads and bounded numbers', () => {
    expect(decodeSurface('{"version":1,"id":"plot","kind":"descent","learningRate":0.2}')?.kind).toBe('descent');
    expect(decodeSurface('{"version":2,"id":"plot","kind":"descent"}')).toBeNull();
    expect(decodeSurface('{"version":1,"id":"plot","kind":"descent","learningRate":5}')).toBeNull();
    expect(decodeSurface('{"version":1,"id":"plot","kind":"descent","script":"fetch()"}')).toBeNull();
    expect(decodeSurface('{"version":1,"id":"board","kind":"whiteboard","nodes":[{"id":"A","x":0,"y":1,"text":"Start"}],"links":[{"from":"A","to":"B"}]}')).toBeNull();
  });

  it('computes descent with the selected rate and rejects actions for other surfaces', () => {
    expect(descentPoints(0.1, 2, 2)).toEqual([4, 2.5600000000000005, 1.6384]);
    const state = { kind: 'descent', rate: 0.1 } as const;
    expect(reduceSurfaceState(state, { type: 'descent-rate', rate: 0.2 })).toEqual({ kind: 'descent', rate: 0.2 });
    expect(reduceSurfaceState(state, { type: 'descent-rate', rate: Number.NaN })).toBe(state);
    expect(reduceSurfaceState(state, { type: 'board-undo' })).toBe(state);
  });
});

it('grades multiple selections as an exact set through the original grader', () => {
  const card = {
    kind: 'choice', answerMode: 'multiple', referenceAnswer: 'A,C',
    options: [{ label: 'A', text: 'One' }, { label: 'B', text: 'Two' }, { label: 'C', text: 'Three' }],
  } as const;
  expect(gradeDeterministically(card, 'C, A').result).toBe('correct');
  expect(gradeDeterministically(card, 'A,B,C').result).toBe('incorrect');
  expect(gradeDeterministically(card, 'C').result).toBe('incorrect');
});

it('binds AI replacement to the issued event and exact revision', () => {
  const patch = decodeSurfaceUpdate(JSON.stringify({ version: 1, kind: 'update', eventId: 'event-a', revision: 3,
    surface: { version: 1, id: 'board', kind: 'whiteboard' } }))!;
  expect(canApplySurfaceUpdate({ revision: 3, eventId: 'event-a', kind: 'whiteboard' }, patch)).toBe(true);
  expect(canApplySurfaceUpdate({ revision: 4, eventId: 'event-a', kind: 'whiteboard' }, patch)).toBe(false);
  expect(canApplySurfaceUpdate({ revision: 3, kind: 'whiteboard' }, patch)).toBe(false);
  expect(canApplySurfaceUpdate({ revision: 3, eventId: 'event-a', kind: 'chart' }, patch)).toBe(false);
  expect(decodeSurfaceUpdate(JSON.stringify({ version: 2, kind: 'update', eventId: 'event-a', revision: 3,
    surface: { version: 1, id: 'board', kind: 'whiteboard' } }))).toBeNull();
});

it('applies board operations atomically and preserves unrelated user shapes and ink', () => {
  const original = {
    nodes: [
      { id: 'a', x: 30, y: 50, text: 'First' },
      { id: 'b', x: 90, y: 50, text: 'Second' },
      { id: 'user', x: 90, y: 100, text: 'Learner note' },
    ],
    links: [{ from: 'a', to: 'b' }],
    strokes: [[{ x: 30, y: 50 }, { x: 32, y: 50 }]],
  };
  const changed = updateBoard(original, [
    { op: 'edit-node', id: 'a', x: 110, text: 'Edited' },
    { op: 'remove-node', id: 'b' },
    { op: 'add-node', node: { id: 'new', x: 140, y: 30, text: 'AI addition' } },
    { op: 'add-link', from: 'a', to: 'new' },
  ])!;
  expect(changed.nodes).toEqual([
    { id: 'a', x: 110, y: 50, text: 'Edited' },
    original.nodes[2],
    { id: 'new', x: 140, y: 30, text: 'AI addition' },
  ]);
  expect(changed.links).toEqual([{ from: 'a', to: 'new' }]);
  expect(changed.strokes).toBe(original.strokes);
  expect(updateBoard(original, [{ op: 'remove-node', id: 'a' }, { op: 'add-link', from: 'a', to: 'b' }])).toBeNull();
  expect(original.nodes).toHaveLength(3);
});

it('changes only named simulation parameters within the schema bounds', () => {
  const surface = {
    version: 1, id: 'simulation', kind: 'simulation',
    simulation: {
      samples: 3, domain: [0, 2],
      parameters: ['a', 'b'].map(name => ({ name, label: name, min: 0, max: 8, step: 1, value: 2 })),
      series: [{ label: 'Result', expression: ['add', 'a', 'b'] }],
    },
  };
  const input = { version: 1, kind: 'update', eventId: 'e', revision: 2, surface, parameters: { a: 7 } };
  const update = decodeSurfaceUpdate(JSON.stringify(input))!;
  expect(stateAfterSurfaceUpdate({ kind: 'simulation', values: { a: 3, b: 6 } }, update))
    .toEqual({ kind: 'simulation', values: { a: 7, b: 6 } });
  expect(decodeSurfaceUpdate(JSON.stringify({ ...input, parameters: { a: 9 } }))).toBeNull();
  expect(decodeSurfaceUpdate(JSON.stringify({ ...input, parameters: { undefinedVariable: 3 } }))).toBeNull();
});

it('captures only finished components from a settled reply', () => {
  const fence = String.fromCharCode(96).repeat(3);
  const valid = '{"version":1,"id":"captured","kind":"whiteboard"}';
  expect(surfaceFences(['Explanation', fence + 'super-tutor-surface', valid, fence,
    fence + 'super-tutor-surface', '{"unfinished":true}'].join('\n'))).toEqual([valid + '\n']);
});

describe('HTML teaching simulation markup compatibility and security isolation', () => {
  const baseSimulation = {
    domain: [0, 4],
    samples: 5,
    parameters: [{ name: 'speed', label: 'Speed', min: 0, max: 10, step: 0.5, value: 2 }],
    series: [{ label: 'Distance', expression: ['mul', 'speed', 'x'] }],
  };

  it('accepts both top-level markup and nested simulation.markup, and rejects conflicting or chart markup', () => {
    const topLevel = decodeSurface(JSON.stringify({
      version: 1, id: 'sim-top', kind: 'simulation', title: 'Physics',
      markup: '<h2>Lab</h2><p>Speed: {{speed}}</p>',
      simulation: baseSimulation,
    }));
    expect(topLevel?.kind).toBe('simulation');
    expect(topLevel && topLevel.kind === 'simulation' ? topLevel.markup : undefined)
      .toBe('<h2>Lab</h2><p>Speed: {{speed}}</p>');

    const nested = decodeSurface(JSON.stringify({
      version: 1, id: 'sim-nested', kind: 'simulation', title: 'Physics',
      simulation: { ...baseSimulation, markup: '<h2>Nested</h2><p>{{result}}</p>' },
    }));
    expect(nested?.kind).toBe('simulation');
    expect(nested && nested.kind === 'simulation' ? nested.markup : undefined)
      .toBe('<h2>Nested</h2><p>{{result}}</p>');

    // Identical top-level and nested markup is accepted
    const identical = decodeSurface(JSON.stringify({
      version: 1, id: 'sim-same', kind: 'simulation',
      markup: '<p>Same</p>',
      simulation: { ...baseSimulation, markup: '<p>Same</p>' },
    }));
    expect(identical?.kind).toBe('simulation');

    // Conflicting top-level vs nested markup is rejected
    expect(decodeSurface(JSON.stringify({
      version: 1, id: 'sim-conflict', kind: 'simulation',
      markup: '<p>Top</p>',
      simulation: { ...baseSimulation, markup: '<p>Nested</p>' },
    }))).toBeNull();

    // Chart kind must never accept markup (top-level or nested)
    expect(decodeSurface(JSON.stringify({
      version: 1, id: 'chart-top', kind: 'chart',
      markup: '<p>Nope</p>',
      simulation: baseSimulation,
    }))).toBeNull();
    expect(decodeSurface(JSON.stringify({
      version: 1, id: 'chart-nested', kind: 'chart',
      simulation: { ...baseSimulation, markup: '<p>Nope</p>' },
    }))).toBeNull();

    // Oversized markup (> 8000 chars) is rejected
    expect(decodeSurface(JSON.stringify({
      version: 1, id: 'sim-huge', kind: 'simulation',
      simulation: { ...baseSimulation, markup: 'a'.repeat(8001) },
    }))).toBeNull();
  });

  it('escapes scripts, attributes, and unsafe tags while enforcing strict script-free CSP', () => {
    const html = simulationMarkup(
      '<h2>Lab</h2><script>alert(1)</script><img src=x onerror=alert(2)><div onclick="evil()">Hi</div><p>v={{speed}}, d={{result}}</p>',
      { speed: 2.5 },
      10,
    );
    expect(html).toContain('content="default-src \'none\'; form-action \'none\'; base-uri \'none\'"');
    expect(html).toContain('<h2>Lab</h2>');
    expect(html).toContain('<p>v=2.5, d=10</p>');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img ');
    expect(html).not.toContain('<div onclick');
    expect(html).toContain('&lt;script&gt;');
  });
});
