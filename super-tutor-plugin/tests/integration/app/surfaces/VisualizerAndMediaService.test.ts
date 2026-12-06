import { describe, expect, it, vi } from 'vitest';

import type { MemoryFileAdapter } from '@/app/memory/MemoryTraceStore';
import {
  validateVisualizationPayload,
  VisualizerAndMediaService,
} from '@/app/surfaces/VisualizerAndMediaService';
import { VISUALIZER_IDS } from '@/core/surfaces/SurfaceModels';

function createMemAdapter(): MemoryFileAdapter {
  const files = new Map<string, string>();
  return {
    exists: async (p) => files.has(p),
    read: async (p) => files.get(p) ?? '',
    write: async (p, c) => { files.set(p, c); },
    mkdir: async () => undefined,
  };
}

describe('Phase 5.9-5.12 Visualizers, Manim, Video Lessons, and Audio Overview', () => {
  it('validates all 8 visualizers including sandboxed HTML rules and handles opt-in Manim/Remotion/TTS sidecars transparently', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ mediaUrl: 'http://127.0.0.1:9999/out.mp4', notes: 'Clean render' }),
    }));
    const executor = vi.fn(async ({ systemPrompt }) => {
      if (systemPrompt.includes('video lesson storyboard')) {
        return JSON.stringify([{ sceneIndex: 1, title: 'Intro', narrationScript: 'Welcome', visualCue: 'Graph', durationSec: 15 }]);
      }
      return 'class EigenScene(Scene): pass';
    });

    const svc = new VisualizerAndMediaService(createMemAdapter(), executor, fetchMock);
    expect(svc.listVisualizers()).toEqual(VISUALIZER_IDS);
    expect(VISUALIZER_IDS).toHaveLength(8);

    // HTML validator enforces doctype/viewport/control/reset; SVG blocks <script>
    expect(validateVisualizationPayload('svg', '<svg><script>alert(1)</script></svg>').valid).toBe(false);
    expect(validateVisualizationPayload('svg', '<svg viewBox="0 0 100 100"><circle r="10"/></svg>').valid).toBe(true);
    expect(validateVisualizationPayload('chartjs', '{"type":"bar","data":{}}').valid).toBe(true);
    const goodHtml = '<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width"></head><body><button id="reset">Reset</button><script>console.log(1)</script></body></html>';
    const htmlArt = await svc.createVisualization({ visualizerId: 'html', title: 'Eigen Explorer', payload: goodHtml });
    expect(htmlArt.validationPassed).toBe(true);
    expect(htmlArt.sandboxed).toBe(true);

    // Unconfigured sidecars report sidecar_not_configured transparently
    const unconfManim = await svc.createManimAnimation({ concept: 'Eigenvectors', renderViaSidecar: true });
    expect(unconfManim.status).toBe('sidecar_not_configured');
    expect(unconfManim.pythonCode).toContain('EigenScene');

    const unconfAudio = await svc.createAudioOverview({ title: 'Audio 1', sourceText: 'Spectral theorem.', synthesizeViaSidecar: true });
    expect(unconfAudio.status).toBe('sidecar_not_configured');

    // Configured sidecars execute HTTP dispatch
    svc.configureSidecars({
      manimEndpointUrl: 'http://127.0.0.1:9999/manim',
      remotionEndpointUrl: 'http://127.0.0.1:9999/remotion',
      ttsEndpointUrl: 'http://127.0.0.1:9999/tts',
    });
    const renderedManim = await svc.createManimAnimation({ concept: 'SVD', renderViaSidecar: true });
    expect(renderedManim.status).toBe('rendered');
    expect(renderedManim.outputMediaUrl).toBe('http://127.0.0.1:9999/out.mp4');

    const renderedVideo = await svc.createVideoLesson({ title: 'SVD Lesson', topicOutline: 'U Sigma V^T', renderViaSidecar: true });
    expect(renderedVideo.status).toBe('rendered');

    const synthAudio = await svc.createAudioOverview({ title: 'SVD Audio', sourceText: 'SVD factorizes matrices.', synthesizeViaSidecar: true });
    expect(synthAudio.status).toBe('synthesized');
  });
});
