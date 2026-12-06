export interface SimulationParameter {
  readonly name: string;
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly value: number;
}

type Operator = 'add' | 'sub' | 'mul' | 'div' | 'pow' | 'sin' | 'cos' | 'abs' | 'sqrt';
export type Expression = number | string | readonly [Operator, ...Expression[]];
export interface Simulation {
  readonly parameters: readonly SimulationParameter[];
  readonly domain: readonly [number, number];
  readonly samples: number;
  readonly series: readonly { readonly label: string; readonly expression: Expression }[];
}
export type ParameterValues = Readonly<Record<string, number>>;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1e6;
const operatorArity = new Map<string, number>([
  ['add', 2], ['sub', 2], ['mul', 2], ['div', 2], ['pow', 2],
  ['sin', 1], ['cos', 1], ['abs', 1], ['sqrt', 1],
]);

function expression(value: unknown, variables: ReadonlySet<string>, depth = 0): value is Expression {
  if (depth > 7) return false;
  if (finite(value)) return true;
  if (typeof value === 'string') return variables.has(value);
  if (!Array.isArray(value) || typeof value[0] !== 'string' || operatorArity.get(value[0]) !== value.length - 1) return false;
  return value.slice(1).every(child => expression(child, variables, depth + 1));
}

function parameter(value: unknown): value is SimulationParameter {
  if (!isRecord(value) || typeof value.name !== 'string' || !/^[a-z][a-z0-9_]{0,23}$/i.test(value.name)
    || value.name === 'x' || typeof value.label !== 'string' || value.label.length > 80) return false;
  const { min, max, step, value: initial } = value;
  return finite(min) && finite(max) && finite(step) && finite(initial)
    && min < max && step > 0 && step <= max - min && initial >= min && initial <= max;
}

export function decodeSimulation(value: unknown): Simulation | null {
  if (!isRecord(value) || !Array.isArray(value.parameters) || value.parameters.length > 8
    || !value.parameters.every(parameter) || !Array.isArray(value.domain) || value.domain.length !== 2
    || !finite(value.domain[0]) || !finite(value.domain[1]) || value.domain[0] >= value.domain[1]
    || typeof value.samples !== 'number' || !Number.isInteger(value.samples) || value.samples < 2 || value.samples > 160
    || !Array.isArray(value.series) || !value.series.length || value.series.length > 4) return null;
  const vars = new Set(['x', ...value.parameters.map(parameter => parameter.name)]);
  if (vars.size !== value.parameters.length + 1 || !value.series.every(entry =>
    isRecord(entry) && typeof entry.label === 'string' && entry.label.length <= 80 && expression(entry.expression, vars))) return null;
  return value as unknown as Simulation;
}

export function parameterValues(simulation: Simulation, values?: unknown): ParameterValues {
  return Object.fromEntries(simulation.parameters.map(parameter => {
    const value = isRecord(values) && Object.hasOwnProperty.call(values, parameter.name) ? values[parameter.name] : undefined;
    return [parameter.name, finite(value) && value >= parameter.min && value <= parameter.max ? value : parameter.value];
  }));
}

function evaluate(expression: Expression, x: number, values: ParameterValues): number {
  if (typeof expression === 'number') return expression;
  if (typeof expression === 'string') return expression === 'x' ? x : values[expression];
  const [operator, a, b] = expression;
  const lhs = evaluate(a, x, values);
  const rhs = b === undefined ? 0 : evaluate(b, x, values);
  switch (operator) {
    case 'add': return lhs + rhs;
    case 'sub': return lhs - rhs;
    case 'mul': return lhs * rhs;
    case 'div': return lhs / rhs;
    case 'pow': return Math.pow(lhs, rhs);
    case 'sin': return Math.sin(lhs);
    case 'cos': return Math.cos(lhs);
    case 'abs': return Math.abs(lhs);
    case 'sqrt': return Math.sqrt(lhs);
  }
}

export function simulate(simulation: Simulation, values: ParameterValues) {
  const [min, max] = simulation.domain;
  const points = Array.from({ length: simulation.samples }, (_, index) => min + (max - min) * index / (simulation.samples - 1));
  return {
    points,
    series: simulation.series.map(series => ({
      label: series.label,
      values: points.map(point => {
        const output = evaluate(series.expression, point, values);
        return Number.isFinite(output) && Math.abs(output) <= 1e10 ? output : null;
      }),
    })),
  };
}
