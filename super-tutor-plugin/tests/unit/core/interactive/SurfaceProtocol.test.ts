import { describe, expect, it } from 'vitest';

import { gradeDeterministically } from '@/core/assessment/DeterministicGrader';
import { canApplySurfaceUpdate, decodeSurface, decodeSurfaceUpdate, descentPoints, reduceSurfaceState } from '@/core/interactive/SurfaceProtocol';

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
