import { describe, expect, it } from 'vitest';

import { decodeSimulation, parameterValues, simulate } from '@/core/interactive/Simulation';

const valid = {
  domain: [0, 2], samples: 3, parameters: [{ name: 'a', label: 'Scale', value: 2, min: 1, max: 5, step: 1 }],
  series: [{ label: 'Result', expression: ['mul', 'a', ['pow', 'x', 2]] }],
};

describe('declarative simulations', () => {
  it('recomputes actual points from validated parameters', () => {
    const simulation = decodeSimulation(valid)!;
    expect(simulate(simulation, parameterValues(simulation, { a: 4 })).series[0].values).toEqual([0, 4, 16]);
    expect(parameterValues(simulation, { a: 40 })).toEqual({ a: 2 });
  });

  it('rejects executable strings, unknown operators and excessive sampling', () => {
    expect(decodeSimulation({ ...valid, series: [{ label: 'Invalid', expression: 'Math.random()' }] })).toBeNull();
    expect(decodeSimulation({ ...valid, samples: 1000 })).toBeNull();
    expect(decodeSimulation({ ...valid, series: [{ label: 'Invalid', expression: ['call', 'a'] }] })).toBeNull();
  });
});
