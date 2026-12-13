// Offline batch renderer (render.html): segments -> per-segment WAV + transparent Live2D video.
// Driven by scripts/render.mjs through Playwright, or by calling window.renderBatch(job) yourself.
// Frames are stepped deterministically (no real-time recording) and streamed to ffmpeg by the dev server.
import { encodeWav, normalize } from './audio';
import { resolveAsset } from './script';
import { Stage } from './stage';
import type { CharacterInfo } from './types';

export interface Segment {
  id: string;
  text: string;
  emotion?: string;
  expression?: string;
  motion?: string;
  lang?: string;
}

export interface RenderOptions {
  voice: string;
  width: number;
  height: number;
  fps: number;
  zoom: number;
  offsetY: number;
  padStart: number; // seconds of idle before speech
  padEnd: number;   // seconds of idle after speech
  speed: number;
  video: boolean;   // false: audio only
}

export interface ManifestEntry extends Segment {
  wav: string;
  video: string | null;
  duration: number;
  speechStart: number;
  speechEnd: number;
}

type Emotions = Record<string, { expression?: string; motion?: string }>;

const LIP_WINDOW = 1024 / 48000; // same window as the player's AnalyserNode (fftSize 1024 @ 48 kHz)

/** Mouth level per video frame, same formula as live playback (RMS -> (rms - 0.012) * 18). */
function lipEnvelope(buf: AudioBuffer, frames: number, fps: number, padStart: number): Float32Array {
  const data = buf.getChannelData(0);
  const sr = buf.sampleRate;
  const win = Math.round(LIP_WINDOW * sr);
  const out = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    const end = Math.round((f / fps - padStart) * sr);
    if (end <= 0 || end - win >= data.length) continue;
    let sum = 0, n = 0;
    for (let i = Math.max(0, end - win); i < Math.min(end, data.length); i++) { sum += data[i] * data[i]; n++; }
    out[f] = n ? Math.max(0, Math.min(1, (Math.sqrt(sum / n) - 0.012) * 18)) : 0;
  }
  return out;
}

/** Pad the voice with silence so the WAV and the video have the same length and timing. */
function padAudio(ctx: BaseAudioContext, buf: AudioBuffer, padStart: number, padEnd: number): AudioBuffer {
  const sr = buf.sampleRate;
  const pre = Math.round(padStart * sr);
  const out = ctx.createBuffer(1, pre + buf.length + Math.round(padEnd * sr), sr);
  out.getChannelData(0).set(buf.getChannelData(0), pre);
  return out;
}

async function api(path: string, body: BodyInit, json = false) {
  const res = await fetch(path, { method: 'POST', body, headers: json ? { 'Content-Type': 'application/json' } : undefined });
  const data = res.headers.get('Content-Type')?.includes('json') ? await res.json() : await res.arrayBuffer();
  if (!res.ok) throw new Error(`${path}: ${(data as { error?: string }).error ?? res.status}`);
  return data;
}

export async function renderBatch(job: { segments: Segment[]; options: RenderOptions }, log: (m: string) => void = console.log) {
  const o = job.options;
  const canvas = document.getElementById('stage') as HTMLCanvasElement;
  canvas.width = o.width; canvas.height = o.height;
  const stage = new Stage(canvas);
  stage.manual = true;
  stage.zoom = o.zoom;
  stage.offsetY = o.offsetY;

  const chars: CharacterInfo[] = await (await fetch('/api/characters')).json();
  const info = chars.find(c => c.key === o.voice);
  if (!info?.packageDir) throw new Error(`Voice "${o.voice}" has no Live2D model (see README)`);
  const emotions: Emotions = await (await fetch('/api/emotions')).json();
  const actor = await stage.load(info);
  stage.visible = [o.voice];
  const ctx = new OfflineAudioContext(1, 1, 48000); // only used to decode / build buffers
  const gl = stage.gl;
  const manifest: ManifestEntry[] = [];

  for (const [i, seg] of job.segments.entries()) {
    const t0 = performance.now();
    const tts = await api('/api/tts', JSON.stringify({ voice: o.voice, text: seg.text, lang: seg.lang ?? 'en', speed: o.speed }), true) as ArrayBuffer;
    const voice = normalize(await ctx.decodeAudioData(tts));
    const audio = padAudio(ctx, voice, o.padStart, o.padEnd);
    const wav = (await api(`/api/render/file?name=${encodeURIComponent(seg.id)}.wav`, encodeWav(audio))).path as string;

    const preset = emotions[seg.emotion ?? ''] ?? {};
    const exp = resolveAsset(info.expressions, seg.expression ?? preset.expression);
    const mot = resolveAsset(info.motions, seg.motion ?? preset.motion);
    let video: string | null = null;
    if (o.video) {
      const frames = Math.ceil(audio.duration * o.fps);
      const lip = lipEnvelope(audio, frames, o.fps, 0);
      await actor.resetPose();
      if (exp) await actor.setExpression(exp.file);
      // Settle physics/expression fades before frame 0 so every clip starts from a steady pose.
      for (let k = 0; k < o.fps; k++) stage.step(1 / o.fps);
      await api('/api/render/start', JSON.stringify({ name: `${seg.id}.webm`, width: o.width, height: o.height, fps: o.fps }), true);
      const motionFrame = Math.round(o.padStart * o.fps * 0.5);
      const pixels = new Uint8Array(o.width * o.height * 4);
      const BATCH = 8;
      let batch: Uint8Array[] = [];
      for (let f = 0; f < frames; f++) {
        if (f === motionFrame && mot) await actor.playMotion(mot.file);
        actor.lip = () => lip[f];
        stage.step(1 / o.fps);
        gl.readPixels(0, 0, o.width, o.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        batch.push(pixels.slice());
        if (batch.length === BATCH || f === frames - 1) {
          const blob = new Blob(batch as BlobPart[]);
          await api('/api/render/frames', blob);
          batch = [];
        }
      }
      actor.lip = null;
      video = (await api('/api/render/end', '', true)).path as string;
    }
    manifest.push({
      ...seg, expression: exp?.name, motion: mot?.name, wav, video,
      duration: +audio.duration.toFixed(3), speechStart: o.padStart, speechEnd: +(o.padStart + voice.duration).toFixed(3),
    });
    log(`[${i + 1}/${job.segments.length}] ${seg.id}: ${voice.duration.toFixed(1)}s speech, ${exp?.name ?? '-'} / ${mot?.name ?? '-'} (${((performance.now() - t0) / 1000).toFixed(1)}s)`);
  }
  return manifest;
}

Object.assign(window, { renderBatch });
