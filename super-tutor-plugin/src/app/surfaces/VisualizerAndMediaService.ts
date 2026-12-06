import type { FetchLike } from '@/app/knowledge/DocumentParserService';
import type { TutorModelExecutor } from '@/app/learning/AdaptiveTutorService';
import type { MemoryFileAdapter } from '@/app/memory/MemoryTraceStore';
import {
  type AudioOverviewJob,
  type ManimAnimationJob,
  type MediaSidecarEndpointConfig,
  type VideoLessonProject,
  type VideoLessonScene,
  type VisualizationArtifact,
  VISUALIZER_IDS,
  type VisualizerId,
} from '@/core/surfaces/SurfaceModels';

const DEFAULT_SURFACE_ROOT = '.super-tutor/surfaces';

/**
 * Validates generated visualization payloads matching DeepTutor `visualizers/builtin.py` rules.
 */
export function validateVisualizationPayload(
  visualizerId: VisualizerId,
  payload: string,
): { readonly valid: boolean; readonly error?: string } {
  const trimmed = payload.trim();
  if (!trimmed) return { valid: false, error: 'Visualization payload is empty.' };

  if (visualizerId === 'svg') {
    if (!/<svg[\s>]/i.test(trimmed)) return { valid: false, error: 'SVG payload must include an <svg> root element.' };
    if (/<script[\s>]/i.test(trimmed)) return { valid: false, error: 'SVG payload must not contain inline <script> tags.' };
    return { valid: true };
  }

  if (visualizerId === 'chartjs') {
    try {
      const parsed = JSON.parse(trimmed) as { type?: string; data?: unknown };
      if (!parsed || typeof parsed !== 'object' || !parsed.type) {
        return { valid: false, error: 'Chart.js JSON must include a "type" field.' };
      }
      return { valid: true };
    } catch {
      return { valid: false, error: 'Chart.js payload must be valid JSON.' };
    }
  }

  if (visualizerId === 'html') {
    const lowered = trimmed.toLowerCase();
    const missing = ['<!doctype', '<html', '<body', '<script'].filter(tok => !lowered.includes(tok));
    if (missing.length > 0) {
      return { valid: false, error: `Interactive HTML missing required elements: ${missing.join(', ')}` };
    }
    if (!lowered.includes('name="viewport"') && !lowered.includes("name='viewport'")) {
      return { valid: false, error: 'Interactive HTML must include a viewport meta tag.' };
    }
    const hasControl = ['<button', '<input', '<select'].some(tok => lowered.includes(tok));
    if (!hasControl) {
      return { valid: false, error: 'Interactive HTML must include at least one learner control.' };
    }
    if (!lowered.includes('reset')) {
      return { valid: false, error: 'Interactive HTML must include a reset control.' };
    }
    return { valid: true };
  }

  return { valid: true };
}

/**
 * Phase 5.9 (All 8 Visualizers with sandboxed HTML validation) +
 * Phase 5.10 (Manim Math Animation), 5.11 (Remotion Video Lessons), and 5.12 (Audio Overview).
 *
 * External media rendering/TTS requires explicit opt-in sidecar configuration;
 * unconfigured sidecars return `sidecar_not_configured` transparently.
 */
export class VisualizerAndMediaService {
  private readonly root: string;
  private readonly artifacts = new Map<string, VisualizationArtifact>();
  private sidecarConfig: MediaSidecarEndpointConfig = {};

  constructor(
    private readonly adapter: MemoryFileAdapter,
    private readonly executor: TutorModelExecutor,
    private readonly fetchImpl?: FetchLike,
    root: string = DEFAULT_SURFACE_ROOT,
  ) {
    this.root = root.replace(/\/+$/, '');
  }

  configureSidecars(config: MediaSidecarEndpointConfig): void {
    this.sidecarConfig = { ...this.sidecarConfig, ...config };
  }

  listVisualizers(): readonly VisualizerId[] {
    return VISUALIZER_IDS;
  }

  // ── 5.9 Visualizers ────────────────────────────────────────────────────────

  async createVisualization(input: {
    readonly visualizerId: VisualizerId;
    readonly title: string;
    readonly payload: string;
  }): Promise<VisualizationArtifact> {
    const check = validateVisualizationPayload(input.visualizerId, input.payload);
    const artifact: VisualizationArtifact = {
      id: `vis_${Date.now()}_${this.artifacts.size + 1}`,
      visualizerId: input.visualizerId,
      title: input.title,
      payload: input.payload,
      sandboxed: input.visualizerId === 'html' || input.visualizerId === 'geogebra',
      validationPassed: check.valid,
      ...(check.error ? { validationError: check.error } : {}),
      createdAt: new Date().toISOString(),
    };
    this.artifacts.set(artifact.id, artifact);
    await this.writeJson(`${this.root}/visualizations.json`, {
      version: 1,
      artifacts: [...this.artifacts.values()],
    });
    return artifact;
  }

  listVisualizations(): VisualizationArtifact[] {
    return [...this.artifacts.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  // ── 5.10 Math Animation (Manim) ────────────────────────────────────────────

  async createManimAnimation(input: {
    readonly concept: string;
    readonly renderViaSidecar?: boolean;
    readonly signal?: AbortSignal;
    readonly onProgress?: (stage: string, percent: number) => void;
  }): Promise<ManimAnimationJob> {
    input.onProgress?.('storyboard', 15);
    const storyboard = await this.executor({
      systemPrompt: 'Design a concise scene-by-scene Manim mathematical animation storyboard.',
      userPrompt: `Concept: ${input.concept}`,
      signal: input.signal,
    });
    input.onProgress?.('code_generation', 45);
    const pythonCode = await this.executor({
      systemPrompt: 'Generate a self-contained Manim Scene Python class for the storyboard.',
      userPrompt: `Concept: ${input.concept}\nStoryboard:\n${storyboard}`,
      signal: input.signal,
    });

    const id = `manim_${Date.now()}`;
    if (!input.renderViaSidecar) {
      input.onProgress?.('code_ready', 100);
      return { id, concept: input.concept, storyboard, pythonCode, status: 'code_ready' };
    }
    if (!this.sidecarConfig.manimEndpointUrl) {
      return {
        id,
        concept: input.concept,
        storyboard,
        pythonCode,
        status: 'sidecar_not_configured',
        errorMessage: 'Manim rendering sidecar endpoint is not configured.',
      };
    }

    input.onProgress?.('sidecar_render', 75);
    const rendered = await this.postSidecar(this.sidecarConfig.manimEndpointUrl, {
      concept: input.concept,
      pythonCode,
    }, input.signal);
    if (!rendered.ok) {
      return {
        id,
        concept: input.concept,
        storyboard,
        pythonCode,
        status: 'error',
        errorMessage: rendered.error,
      };
    }
    input.onProgress?.('rendered', 100);
    return {
      id,
      concept: input.concept,
      storyboard,
      pythonCode,
      status: 'rendered',
      outputMediaUrl: rendered.mediaUrl,
      visualReviewNotes: rendered.notes,
    };
  }

  // ── 5.11 Video Lessons (Remotion) ──────────────────────────────────────────

  async createVideoLesson(input: {
    readonly title: string;
    readonly topicOutline: string;
    readonly renderViaSidecar?: boolean;
    readonly signal?: AbortSignal;
    readonly onProgress?: (stage: string, percent: number) => void;
  }): Promise<VideoLessonProject> {
    input.onProgress?.('storyboard', 25);
    const raw = await this.executor({
      systemPrompt: 'Plan a video lesson storyboard as strict JSON array of scenes: [{"sceneIndex":1,"title":"...","narrationScript":"...","visualCue":"...","durationSec":20}].',
      userPrompt: `Title: ${input.title}\nOutline: ${input.topicOutline}`,
      signal: input.signal,
    });
    const match = /\[[\s\S]*\]/.exec(raw);
    const parsed = match ? (JSON.parse(match[0]) as Partial<VideoLessonScene>[]) : [];
    const scenes: VideoLessonScene[] = (parsed.length > 0 ? parsed : [
      { sceneIndex: 1, title: input.title, narrationScript: input.topicOutline, visualCue: 'Title slide', durationSec: 30 },
    ]).map((s, idx) => ({
      sceneIndex: s.sceneIndex ?? idx + 1,
      title: s.title ?? `Scene ${idx + 1}`,
      narrationScript: s.narrationScript ?? '',
      visualCue: s.visualCue ?? '',
      durationSec: typeof s.durationSec === 'number' ? s.durationSec : 20,
    }));

    const id = `vidlesson_${Date.now()}`;
    if (!input.renderViaSidecar) {
      input.onProgress?.('storyboard_ready', 100);
      return { id, title: input.title, scenes, status: 'storyboard_ready' };
    }
    if (!this.sidecarConfig.remotionEndpointUrl) {
      return {
        id,
        title: input.title,
        scenes,
        status: 'sidecar_not_configured',
        errorMessage: 'Remotion video rendering sidecar endpoint is not configured.',
      };
    }

    input.onProgress?.('sidecar_render', 75);
    const rendered = await this.postSidecar(this.sidecarConfig.remotionEndpointUrl, {
      title: input.title,
      scenes,
    }, input.signal);
    if (!rendered.ok) {
      return { id, title: input.title, scenes, status: 'error', errorMessage: rendered.error };
    }
    input.onProgress?.('rendered', 100);
    return { id, title: input.title, scenes, status: 'rendered', outputVideoUrl: rendered.mediaUrl };
  }

  // ── 5.12 Audio Overview (TTS) ──────────────────────────────────────────────

  async createAudioOverview(input: {
    readonly title: string;
    readonly sourceText: string;
    readonly sourceRefs?: readonly string[];
    readonly voice?: string;
    readonly synthesizeViaSidecar?: boolean;
    readonly signal?: AbortSignal;
    readonly onProgress?: (stage: string, percent: number) => void;
  }): Promise<AudioOverviewJob> {
    input.onProgress?.('script_generation', 30);
    const voice = input.voice?.trim() || 'alloy';
    const script = await this.executor({
      systemPrompt: 'Write a clear, engaging spoken audio lesson script grounded strictly in the provided source text.',
      userPrompt: `Title: ${input.title}\nSource:\n${input.sourceText.slice(0, 2000)}`,
      signal: input.signal,
    });

    const id = `audio_${Date.now()}`;
    const sourceRefs = [...(input.sourceRefs ?? [])];
    if (!input.synthesizeViaSidecar) {
      input.onProgress?.('script_ready', 100);
      return { id, title: input.title, voice, script, sourceRefs, status: 'script_ready' };
    }
    if (!this.sidecarConfig.ttsEndpointUrl) {
      return {
        id,
        title: input.title,
        voice,
        script,
        sourceRefs,
        status: 'sidecar_not_configured',
        errorMessage: 'Audio TTS sidecar/API endpoint is not configured.',
      };
    }

    input.onProgress?.('sidecar_synthesis', 75);
    const synth = await this.postSidecar(this.sidecarConfig.ttsEndpointUrl, {
      title: input.title,
      voice,
      script,
    }, input.signal);
    if (!synth.ok) {
      return { id, title: input.title, voice, script, sourceRefs, status: 'error', errorMessage: synth.error };
    }
    input.onProgress?.('synthesized', 100);
    return {
      id,
      title: input.title,
      voice,
      script,
      sourceRefs,
      status: 'synthesized',
      outputAudioUrl: synth.mediaUrl,
    };
  }

  async testSidecarHealth(
    endpointUrl: string,
    signal?: AbortSignal,
  ): Promise<{ readonly ok: boolean; readonly statusCode?: number; readonly latencyMs: number; readonly error?: string }> {
    const trimmed = endpointUrl.trim();
    if (!trimmed) {
      return { ok: false, latencyMs: 0, error: 'Endpoint URL is empty.' };
    }
    if (signal?.aborted) {
      return { ok: false, latencyMs: 0, error: 'Health check cancelled.' };
    }
    const fetcher = this.fetchImpl ?? (typeof window !== 'undefined' && typeof window.fetch === 'function'
      ? window.fetch.bind(window)
      : undefined);
    if (!fetcher) {
      return { ok: false, latencyMs: 0, error: 'No HTTP fetch implementation available.' };
    }
    const healthUrl = trimmed.endsWith('/health') ? trimmed : `${trimmed.replace(/\/+$/, '')}/health`;
    const start = Date.now();
    try {
      const response = await fetcher(healthUrl, {
        method: 'GET',
        headers: this.sidecarConfig.apiKey ? { Authorization: `Bearer ${this.sidecarConfig.apiKey}` } : {},
        signal,
      });
      const latencyMs = Date.now() - start;
      if (!response.ok) {
        return { ok: false, statusCode: response.status, latencyMs, error: `HTTP ${response.status}` };
      }
      return { ok: true, statusCode: response.status, latencyMs };
    } catch (error) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private async postSidecar(
    endpointUrl: string,
    payload: unknown,
    signal?: AbortSignal,
  ): Promise<{ readonly ok: boolean; readonly mediaUrl?: string; readonly notes?: string; readonly error?: string }> {
    if (signal?.aborted) {
      return { ok: false, error: 'Sidecar request cancelled.' };
    }
    const fetcher = this.fetchImpl ?? (typeof window !== 'undefined' && typeof window.fetch === 'function'
      ? window.fetch.bind(window)
      : undefined);
    if (!fetcher) {
      return { ok: false, error: 'No HTTP fetch implementation available.' };
    }
    try {
      const response = await fetcher(endpointUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(this.sidecarConfig.apiKey ? { Authorization: `Bearer ${this.sidecarConfig.apiKey}` } : {}),
        },
        body: JSON.stringify(payload),
        signal,
      });
      if (!response.ok) {
        return { ok: false, error: `Sidecar returned HTTP ${response.status}.` };
      }
      const parsed = JSON.parse(await response.text()) as { url?: string; mediaUrl?: string; notes?: string };
      return { ok: true, mediaUrl: parsed.mediaUrl ?? parsed.url, notes: parsed.notes };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  private async writeJson(path: string, data: unknown): Promise<void> {
    if (this.adapter.mkdir) {
      const parts = path.split('/');
      parts.pop();
      let cur = '';
      for (const p of parts) {
        cur = cur ? `${cur}/${p}` : p;
        if (!(await this.adapter.exists(cur))) await this.adapter.mkdir(cur);
      }
    }
    await this.adapter.write(path, JSON.stringify(data, null, 2));
  }
}
