import {
  type VisualizationArtifact,
  VISUALIZER_IDS,
  type VisualizerId,
} from '@/core/surfaces/SurfaceModels';

const STRICT_SANDBOX_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:;";

export function listRenderedVisualizerIds(): readonly VisualizerId[] {
  return VISUALIZER_IDS;
}

/**
 * Strips script tags, event handlers, and javascript: URIs from SVG payloads.
 */
export function sanitizeSvgPayload(rawSvg: string): string {
  return rawSvg
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript:/gi, '');
}

/**
 * Wraps HTML visualization payload in a strict CSP document so sandboxed iframes
 * cannot access parent DOM, network endpoints, or host storage.
 */
export function wrapSandboxedHtmlWithCsp(rawHtml: string): string {
  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${STRICT_SANDBOX_CSP}">`;
  if (/<head[^>]*>/i.test(rawHtml)) {
    return rawHtml.replace(/<head[^>]*>/i, (match) => `${match}${cspMeta}`);
  }
  return `<!doctype html><html><head>${cspMeta}</head><body>${rawHtml}</body></html>`;
}

/**
 * Renders any of the 8 DeepTutor visualizer artifacts into an Obsidian container.
 */
export function renderVisualizationArtifact(
  container: HTMLElement,
  artifact: VisualizationArtifact,
): HTMLElement {
  const wrapper = container.createDiv({
    cls: `super-tutor-viz super-tutor-viz-${artifact.visualizerId}`,
  });
  wrapper.createEl('h4', { text: `${artifact.title} (${artifact.visualizerId})` });

  if (!artifact.validationPassed) {
    wrapper.createEl('p', {
      cls: 'super-tutor-viz-error',
      text: `Validation failed: ${artifact.validationError ?? 'invalid payload'}`,
    });
    return wrapper;
  }

  switch (artifact.visualizerId) {
    case 'svg': {
      const safeSvg = sanitizeSvgPayload(artifact.payload);
      wrapper.createEl('pre', { cls: 'super-tutor-viz-svg-source', text: safeSvg });
      break;
    }
    case 'mermaid':
    case 'mindmap': {
      wrapper.createEl('pre', { cls: `mermaid super-tutor-viz-${artifact.visualizerId}`, text: artifact.payload });
      break;
    }
    case 'chartjs': {
      try {
        const parsed = JSON.parse(artifact.payload) as {
          type?: string;
          data?: { labels?: unknown[]; datasets?: Array<{ label?: string; data?: unknown[] }> };
        };
        wrapper.createEl('p', { text: `Chart type: ${parsed.type ?? 'unknown'}` });
        const labels = parsed.data?.labels ?? [];
        const datasets = parsed.data?.datasets ?? [];
        if (labels.length > 0 && datasets.length > 0) {
          const table = wrapper.createEl('table', { cls: 'super-tutor-viz-chart-table' });
          const headerRow = table.createEl('tr');
          headerRow.createEl('th', { text: 'Label' });
          for (const ds of datasets) {
            headerRow.createEl('th', { text: ds.label ?? 'Series' });
          }
          for (let i = 0; i < labels.length; i += 1) {
            const row = table.createEl('tr');
            const labelVal = labels[i];
            row.createEl('td', {
              text: typeof labelVal === 'string' || typeof labelVal === 'number' ? String(labelVal) : JSON.stringify(labelVal),
            });
            for (const ds of datasets) {
              const cell = ds.data?.[i];
              row.createEl('td', {
                text: cell === undefined || cell === null
                  ? ''
                  : typeof cell === 'string' || typeof cell === 'number' || typeof cell === 'boolean'
                    ? String(cell)
                    : JSON.stringify(cell),
              });
            }
          }
        }
      } catch {
        wrapper.createEl('pre', { text: artifact.payload });
      }
      break;
    }
    case 'html': {
      wrapper.createEl('iframe', {
        cls: 'super-tutor-sandbox-iframe',
        attr: {
          sandbox: 'allow-scripts',
          srcdoc: wrapSandboxedHtmlWithCsp(artifact.payload),
        },
      });
      break;
    }
    case 'geogebra': {
      wrapper.createEl('p', { text: 'Interactive geometry construction specification:' });
      wrapper.createEl('pre', { cls: 'super-tutor-viz-geogebra', text: artifact.payload });
      break;
    }
    case 'manim_video': {
      const trimmed = artifact.payload.trim();
      if (/^(https?:\/\/|data:video\/)/i.test(trimmed)) {
        wrapper.createEl('video', {
          cls: 'super-tutor-viz-video',
          attr: { controls: 'true', src: trimmed },
        });
      } else {
        wrapper.createEl('pre', { cls: 'super-tutor-viz-manim-script', text: trimmed });
      }
      break;
    }
    case 'manim_image': {
      const trimmed = artifact.payload.trim();
      if (/^(https?:\/\/|data:image\/)/i.test(trimmed)) {
        wrapper.createEl('img', {
          cls: 'super-tutor-viz-image',
          attr: { src: trimmed, alt: artifact.title },
        });
      } else {
        wrapper.createEl('pre', { cls: 'super-tutor-viz-manim-image', text: trimmed });
      }
      break;
    }
  }

  return wrapper;
}
