import { CategoryScale, Chart, LinearScale, LineController, LineElement, PointElement, Tooltip } from 'chart.js';

import { type ParameterValues, parameterValues, simulate } from '@/core/interactive/Simulation';
import type { SurfaceAction, SurfaceDescription, SurfaceState } from '@/core/interactive/SurfaceProtocol';

const safeTags = new Set(['p', 'div', 'section', 'h2', 'h3', 'h4', 'strong', 'em', 'small', 'ul', 'ol', 'li', 'code', 'pre', 'br', 'span']);
const colors = ['#7b62d0', '#277fa1', '#ba6637', '#3c8159'];

function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

/** Only a small set of structural tags cross into an opaque, script-free iframe. */
export function simulationMarkup(source: string, values: ParameterValues, result: number | null): string {
  const interpolated = source.replace(/\{\{([a-z][a-z0-9_]*)\}\}/gi, (_, name: string) => {
    const value = name === 'result' ? result : Object.hasOwnProperty.call(values, name) ? values[name] : null;
    return value === null || value === undefined ? '—' : Number(value.toPrecision(5)).toString();
  });
  const tokens = interpolated.split(/(<[^>]*>)/u);
  const content = tokens.map(token => {
    const tag = /^<(\/?)([a-z][a-z0-9]*)\s*>$/i.exec(token);
    return tag && safeTags.has(tag[2].toLowerCase()) ? `<${tag[1]}${tag[2].toLowerCase()}>` : escapeHtml(token);
  }).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; form-action 'none'; base-uri 'none'"></head><body>${content}</body></html>`;
}

export function mountSimulation(
  container: HTMLElement,
  surface: Extract<SurfaceDescription, { kind: 'chart' | 'simulation' }>,
  initial: ParameterValues,
  dispatch: (action: SurfaceAction) => void,
): { update: (state: SurfaceState) => void; destroy: () => void } {
  Chart.register(LineController, LineElement, PointElement, LinearScale, CategoryScale, Tooltip);
  let values = initial;
  const controls = container.createDiv({ cls: 'super-tutor-surface-actions' });
  const fields = surface.simulation.parameters.map(parameter => {
    const label = controls.createEl('label', { text: parameter.label });
    const readout = label.createSpan();
    const input = label.createEl('input', { attr: { type: 'range', min: String(parameter.min), max: String(parameter.max), step: String(parameter.step) } });
    input.oninput = () => show({ ...values, [parameter.name]: Number(input.value) });
    input.onchange = () => dispatch({ type: 'parameters', values: parameterValues(surface.simulation, values) });
    return { name: parameter.name, input, readout };
  });
  const frame = container.createDiv({ cls: 'super-tutor-surface-chart' });
  const canvas = frame.createEl('canvas', { attr: { role: 'img', 'aria-label': 'Interactive simulation chart' } });
  const chart = new Chart<'line', (number | null)[], string>(canvas, {
    type: 'line',
    data: { labels: [], datasets: [] },
    options: { animation: false, responsive: true, maintainAspectRatio: false },
  });
  const iframe = surface.kind === 'simulation' && surface.markup
    ? container.createEl('iframe', { cls: 'super-tutor-surface-simulation', attr: { sandbox: '', title: 'Simulation output', referrerpolicy: 'no-referrer' } })
    : null;
  const summary = container.createEl('p', { attr: { role: 'status' } });
  function show(next: ParameterValues): void {
    values = next;
    for (const { input, readout, name } of fields) {
      input.value = String(next[name]);
      readout.setText(' ' + Number(next[name].toPrecision(5)).toString());
    }
    const graph = simulate(surface.simulation, next);
    chart.data.labels = graph.points.map(point => Number(point.toPrecision(5)).toString());
    chart.data.datasets = graph.series.map((series, index) => ({
      label: series.label, data: series.values, borderColor: colors[index], pointRadius: 2,
    }));
    chart.update('none');
    const last = graph.series[0].values.at(-1) ?? null;
    summary.setText(last === null ? 'The final point is outside the numeric domain.' : `Final value: ${last.toPrecision(5)}`);
    if (iframe && surface.markup) iframe.srcdoc = simulationMarkup(surface.markup, next, last);
  }
  show(initial);
  return {
    update: state => { if (state.kind === 'chart' || state.kind === 'simulation') show(state.values); },
    destroy: () => { chart.destroy(); iframe?.remove(); },
  };
}
