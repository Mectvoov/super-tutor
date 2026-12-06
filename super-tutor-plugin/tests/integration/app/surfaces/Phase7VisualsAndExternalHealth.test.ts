import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';

import { PartnersAndProfilesService } from '@/app/collaboration/PartnersAndProfilesService';
import { VisualizerAndMediaService } from '@/app/surfaces/VisualizerAndMediaService';
import {
  type VisualizationArtifact,
  VISUALIZER_IDS,
} from '@/core/surfaces/SurfaceModels';
import {
  listRenderedVisualizerIds,
  renderVisualizationArtifact,
  sanitizeSvgPayload,
  wrapSandboxedHtmlWithCsp,
} from '@/features/surfaces/VisualizationRenderer';

const tmpDirs: string[] = [];

function createTempAdapter() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'st-phase7c-'));
  tmpDirs.push(root);
  const abs = (rel: string) => path.join(root, rel);
  return {
    adapter: {
      exists: async (rel: string) => fs.existsSync(abs(rel)),
      read: async (rel: string) => fs.readFileSync(abs(rel), 'utf8'),
      write: async (rel: string, data: string) => {
        fs.mkdirSync(path.dirname(abs(rel)), { recursive: true });
        fs.writeFileSync(abs(rel), data, 'utf8');
      },
      mkdir: async (rel: string) => {
        fs.mkdirSync(abs(rel), { recursive: true });
      },
    },
  };
}

interface MockEl {
  tagName: string;
  textContent: string;
  className: string;
  attrs: Record<string, string>;
  children: MockEl[];
  createDiv: (opts?: { cls?: string }) => MockEl;
  createEl: (tag: string, opts?: { text?: string; cls?: string; attr?: Record<string, string> }) => MockEl;
}

function createMockElement(tag = 'div', text = ''): MockEl {
  const children: MockEl[] = [];
  const el: MockEl = {
    tagName: tag.toUpperCase(),
    textContent: text,
    className: '',
    attrs: {},
    children,
    createDiv(opts) {
      const child = createMockElement('div');
      if (opts?.cls) child.className = opts.cls;
      children.push(child);
      return child;
    },
    createEl(childTag, opts) {
      const child = createMockElement(childTag, opts?.text ?? '');
      if (opts?.cls) child.className = opts.cls;
      if (opts?.attr) child.attrs = { ...opts.attr };
      children.push(child);
      return child;
    },
  };
  return el;
}

describe('Phase 7.4 & 7.6 — Visualization Renderers, Media Sidecar & Real Channel Health (G-09, G-10, G-16)', () => {
  afterEach(() => {
    while (tmpDirs.length > 0) {
      const dir = tmpDirs.pop();
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('7.4 (G-09): renders all 8 visualizers safely with SVG sanitization and strict CSP HTML sandboxing', () => {
    expect(listRenderedVisualizerIds()).toEqual(VISUALIZER_IDS);
    expect(listRenderedVisualizerIds().length).toBe(8);

    const sanitized = sanitizeSvgPayload('<svg onload="alert(1)"><script>evil()</script><circle r="5"/></svg>');
    expect(sanitized).not.toContain('<script');
    expect(sanitized).not.toContain('onload');
    expect(sanitized).toContain('<circle r="5"/>');

    const wrappedHtml = wrapSandboxedHtmlWithCsp('<div>Interactive Demo</div>');
    expect(wrappedHtml).toContain("default-src 'none'");
    expect(wrappedHtml).toContain('Interactive Demo');

    const samples: Record<(typeof VISUALIZER_IDS)[number], string> = {
      svg: '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>',
      mermaid: 'graph TD; A-->B;',
      mindmap: 'mindmap\n  root((Math))',
      chartjs: JSON.stringify({ type: 'bar', data: { labels: ['Q1', 'Q2'], datasets: [{ label: 'Score', data: [80, 95] }] } }),
      html: '<p>Hello</p>',
      geogebra: 'A=(0,0); B=(3,4); Segment(A,B)',
      manim_video: 'https://example.local/video.mp4',
      manim_image: 'https://example.local/frame.png',
    };

    for (const vid of VISUALIZER_IDS) {
      const root = createMockElement('div');
      const artifact: VisualizationArtifact = {
        id: `viz_${vid}`,
        visualizerId: vid,
        title: `Test ${vid}`,
        payload: samples[vid],
        sandboxed: vid === 'html',
        validationPassed: true,
        createdAt: new Date().toISOString(),
      };
      const rendered = renderVisualizationArtifact(root as unknown as HTMLElement, artifact) as unknown as MockEl;
      expect(rendered.className).toContain(`super-tutor-viz-${vid}`);
      expect(rendered.children.length).toBeGreaterThanOrEqual(2);
    }

    // Verify HTML uses sandboxed iframe with CSP
    const htmlRoot = createMockElement('div');
    const htmlNode = renderVisualizationArtifact(htmlRoot as unknown as HTMLElement, {
      id: 'viz_html_check',
      visualizerId: 'html',
      title: 'Sandbox HTML',
      payload: '<div>Demo</div>',
      sandboxed: true,
      validationPassed: true,
      createdAt: new Date().toISOString(),
    }) as unknown as MockEl;
    const iframe = htmlNode.children.find(c => c.tagName === 'IFRAME');
    expect(iframe?.attrs.sandbox).toBe('allow-scripts');
    expect(iframe?.attrs.srcdoc).toContain("default-src 'none'");
  });

  it('7.4 (G-10): supports media sidecar progress reporting, AbortSignal cancellation, and health probes', async () => {
    const { adapter } = createTempAdapter();
    let healthStatus = 200;
    const service = new VisualizerAndMediaService(
      adapter,
      async () => 'Storyboard / Manim code',
      async (url, init) => {
        if (init?.signal?.aborted) {
          throw new Error('Request aborted');
        }
        if (url.endsWith('/health')) {
          return { ok: healthStatus === 200, status: healthStatus, text: async () => '{}' };
        }
        return { ok: true, status: 200, text: async () => JSON.stringify({ mediaUrl: 'https://sidecar.local/out.mp4' }) };
      },
    );
    service.configureSidecars({ manimEndpointUrl: 'https://sidecar.local/manim' });

    const okHealth = await service.testSidecarHealth('https://sidecar.local/manim');
    expect(okHealth.ok).toBe(true);
    expect(okHealth.statusCode).toBe(200);

    healthStatus = 503;
    const badHealth = await service.testSidecarHealth('https://sidecar.local/manim');
    expect(badHealth.ok).toBe(false);
    expect(badHealth.error).toContain('503');

    const stages: string[] = [];
    const job = await service.createManimAnimation({
      concept: 'Fourier Transform',
      renderViaSidecar: true,
      onProgress: (stage) => stages.push(stage),
    });
    expect(job.status).toBe('rendered');
    expect(stages).toEqual(['storyboard', 'code_generation', 'sidecar_render', 'rendered']);

    const ac = new AbortController();
    ac.abort();
    const cancelledHealth = await service.testSidecarHealth('https://sidecar.local/manim', ac.signal);
    expect(cancelledHealth.ok).toBe(false);
    expect(cancelledHealth.error).toContain('cancelled');
  });

  it('7.6 (G-16): reports channel connectivity from active health probe rather than static configuration', async () => {
    const { adapter } = createTempAdapter();
    let bridgeHealthy = false;
    const service = new PartnersAndProfilesService(
      adapter,
      undefined,
      undefined,
      async (url) => {
        if (url.endsWith('/health')) {
          return bridgeHealthy
            ? { ok: true, status: 200, text: async () => '{"ok":true}' }
            : { ok: false, status: 502, text: async () => 'Bad Gateway' };
        }
        return { ok: true, status: 200, text: async () => '{}' };
      },
    );

    const configured = await service.configureChannel({
      channelId: 'telegram',
      bridgeEndpointUrl: 'https://bridge.local/telegram',
      authorizedByUser: true,
      enabled: true,
    });
    // Must NOT claim connected just because config exists!
    expect(configured.connected).toBe(false);
    expect(configured.healthStatus).toBe('unknown');

    // Failing probe -> unhealthy, connected false, lastError recorded
    const failedProbe = await service.probeChannelHealth('telegram');
    expect(failedProbe.connected).toBe(false);
    expect(failedProbe.healthStatus).toBe('unhealthy');
    expect(failedProbe.lastError).toContain('502');

    // Healthy probe -> connected true, healthStatus healthy
    bridgeHealthy = true;
    const okProbe = await service.probeChannelHealth('telegram');
    expect(okProbe.connected).toBe(true);
    expect(okProbe.healthStatus).toBe('healthy');
    expect(okProbe.lastCheckedAt).toBeDefined();
  });
});
