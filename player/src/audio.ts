import type { TimedLine } from './types';

export class AudioEngine {
  readonly ctx = new AudioContext();
  /** Everything played also goes here, so a recording gets the voice track. */
  readonly recordDest = this.ctx.createMediaStreamDestination();

  async decode(wav: ArrayBuffer): Promise<AudioBuffer> {
    return this.ctx.decodeAudioData(wav.slice(0));
  }

  /** Schedule a buffer at absolute context time `when`; returns a mouth-level probe and a stopper. */
  schedule(buffer: AudioBuffer, when: number) {
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    const analyser = this.ctx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.7;
    src.connect(analyser);
    analyser.connect(this.ctx.destination);
    analyser.connect(this.recordDest);
    src.start(when);
    const samples = new Uint8Array(analyser.fftSize);
    const level = () => {
      analyser.getByteTimeDomainData(samples);
      let sum = 0;
      for (const s of samples) { const c = (s - 128) / 128; sum += c * c; }
      const rms = Math.sqrt(sum / samples.length);
      return Math.max(0, Math.min(1, (rms - 0.012) * 18));
    };
    return { level, stop: () => { try { src.stop(); } catch { /* not started */ } } };
  }
}

/** Scale in place so the loudest sample hits `peak` (GPT-SoVITS output level varies a lot by reference clip). */
export function normalize(buf: AudioBuffer, peak = 0.9): AudioBuffer {
  let max = 0;
  for (let c = 0; c < buf.numberOfChannels; c++) for (const s of buf.getChannelData(c)) max = Math.max(max, Math.abs(s));
  if (max > 1e-4) {
    const gain = peak / max;
    for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < d.length; i++) d[i] *= gain; }
  }
  return buf;
}

/** Mix all timed lines into one mono track at their start offsets. */
export async function mixdown(lines: TimedLine[], tail = 0.5): Promise<AudioBuffer> {
  const rate = lines[0]?.audio.sampleRate ?? 32000;
  const total = Math.ceil(((lines.at(-1)?.end ?? 0) + tail) * rate);
  const off = new OfflineAudioContext(1, Math.max(total, 1), rate);
  for (const l of lines) {
    const s = off.createBufferSource();
    s.buffer = l.audio;
    s.connect(off.destination);
    s.start(l.start);
  }
  return off.startRendering();
}

export function encodeWav(buf: AudioBuffer): ArrayBuffer {
  const data = buf.getChannelData(0);
  const out = new ArrayBuffer(44 + data.length * 2);
  const v = new DataView(out);
  const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + data.length * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, buf.sampleRate, true); v.setUint32(28, buf.sampleRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, data.length * 2, true);
  for (let i = 0; i < data.length; i++) {
    const s = Math.max(-1, Math.min(1, data[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return out;
}
