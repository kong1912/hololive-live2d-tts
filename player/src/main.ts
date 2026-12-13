// UI wiring: script -> /api/tts -> timeline -> stage playback / recording -> exports.
import { AudioEngine, encodeWav, mixdown, normalize } from './audio';
import { lineFileName, save, sessionName, toSrt, toTimeline } from './exporters';
import { playTimeline } from './playback';
import { parseScript, validate } from './script';
import { Stage } from './stage';
import type { CharacterInfo, ScriptLine, TimedLine } from './types';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const ui = {
  script: $<HTMLTextAreaElement>('script'), lines: $<HTMLOListElement>('lines'), log: $<HTMLPreElement>('log'),
  canvas: $<HTMLCanvasElement>('stage'),
  // Settings (persisted in localStorage under the same keys)
  lang: $<HTMLSelectElement>('lang'), speed: $<HTMLInputElement>('speed'), gap: $<HTMLInputElement>('gap'),
  layout: $<HTMLSelectElement>('layout'), bg: $<HTMLSelectElement>('bg'), res: $<HTMLSelectElement>('res'),
  prores: $<HTMLSelectElement>('prores'), zoom: $<HTMLInputElement>('zoom'), offY: $<HTMLInputElement>('offY'),
  // Buttons
  gen: $<HTMLButtonElement>('btnGen'), play: $<HTMLButtonElement>('btnPlay'), rec: $<HTMLButtonElement>('btnRec'),
  exp: $<HTMLButtonElement>('btnExport'), stop: $<HTMLButtonElement>('btnStop'),
  // Asset browser
  assetChar: $<HTMLSelectElement>('assetChar'), expList: $('expList'), motList: $('motList'),
};
const SETTINGS = ['lang', 'speed', 'gap', 'layout', 'bg', 'res', 'prores', 'zoom', 'offY'] as const;
/** Changing these invalidates generated audio. */
const AUDIO_SETTINGS = new Set(['lang', 'speed', 'gap']);

const SAMPLE = `# speaker [expression] (motion) @lang +pause: text
gura [joy] (happy-01): A! Hello everyone, it's me, Gura!
fauna [smile] (yes-01): Hello, Saplings! Fauna here. Gura, did you eat breakfast yet?
mumei [surprise] (surprise-01): Wait, breakfast? It's already the evening, guys.
gura [doya] (doya-01): Breakfast is whenever I wake up. That's the rule.
`;

const BACKGROUNDS: Record<string, [number, number, number, number]> = {
  transparent: [0, 0, 0, 0], green: [0, 1, 0, 1], dark: [0.1, 0.11, 0.14, 1],
};
const LEAD_IN = 0.3; // seconds of silence before the first line (also covers recorder start-up)

const audio = new AudioEngine();
const stage = new Stage(ui.canvas);
let chars = new Map<string, CharacterInfo>();
let timed: TimedLine[] | null = null;
let stopPlayback: (() => void) | null = null;

function log(msg: string) {
  ui.log.textContent = `${new Date().toLocaleTimeString()}  ${msg}\n` + ui.log.textContent;
}

function setReady(ready: boolean) {
  ui.play.disabled = ui.rec.disabled = ui.exp.disabled = !ready;
}

const speakersOf = (lines: ScriptLine[]) => [...new Set(lines.map(l => l.speaker))].filter(k => chars.has(k));
const parsedScript = () => parseScript(ui.script.value, ui.lang.value);

function applySettings() {
  const [w, h] = ui.res.value.split('x').map(Number);
  if (ui.canvas.width !== w || ui.canvas.height !== h) {
    ui.canvas.width = w; ui.canvas.height = h;
    for (const a of stage.actors.values()) a.model.resize(w, h);
  }
  stage.zoom = +ui.zoom.value;
  stage.offsetY = +ui.offY.value;
  stage.background = BACKGROUNDS[ui.bg.value];
  localStorage.setItem('player.view', JSON.stringify(Object.fromEntries(SETTINGS.map(k => [k, ui[k].value]))));
}

/** Load the speakers' models and show either everyone or just the first speaker. */
async function showActors(keys: string[]) {
  await Promise.all(keys.map(k => stage.load(chars.get(k)!)));
  stage.visible = ui.layout.value === 'all' ? keys : keys.slice(0, 1);
}

function renderLines(lines: ScriptLine[]) {
  ui.lines.replaceChildren(...lines.map(l => {
    const li = document.createElement('li');
    li.dataset.index = String(l.index);
    li.innerHTML = `<b></b> <span class="text"></span> <span class="meta"></span>`;
    li.querySelector('b')!.textContent = l.speaker;
    li.querySelector('.text')!.textContent = l.text;
    li.querySelector('.meta')!.textContent = [l.expression && `[${l.expression}]`, l.motion && `(${l.motion})`].filter(Boolean).join(' ');
    li.onclick = () => { if (timed) void play(l.index); };
    return li;
  }));
}

function markLine(index: number, state: '' | 'active' | 'err', meta?: string) {
  const li = ui.lines.querySelector<HTMLLIElement>(`li[data-index="${index}"]`);
  if (!li) return;
  li.classList.toggle('active', state === 'active');
  li.classList.toggle('err', state === 'err');
  if (meta !== undefined) li.querySelector('.meta')!.textContent = meta;
}

async function synthesize(l: ScriptLine): Promise<{ audio: AudioBuffer; cached: boolean }> {
  const res = await fetch('/api/tts', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ voice: l.speaker, text: l.text, lang: l.lang, speed: +ui.speed.value }),
  });
  if (!res.ok) {
    const err: string = (await res.json().catch(() => ({}))).error ?? res.statusText;
    throw new Error(`Line ${l.index + 1}: ${err}${/fetch failed|ECONNREFUSED/.test(err) ? ' (is the TTS server running? start-tts.ps1)' : ''}`);
  }
  // GPT-SoVITS output level depends on the reference clip; normalize so lip sync and mix are consistent.
  return { audio: normalize(await audio.decode(await res.arrayBuffer())), cached: res.headers.get('X-TTS-Cached') === 'true' };
}

async function generate() {
  stopPlayback?.();
  await audio.ctx.resume();
  setReady(false);
  timed = null;
  const { lines, errors } = parsedScript();
  renderLines(lines);
  const problems = [...errors, ...validate(lines, chars)];
  if (!lines.length) problems.push('Script is empty');
  if (problems.length) { problems.forEach(log); return; }

  ui.gen.disabled = true;
  try {
    await showActors(speakersOf(lines));
    const out: TimedLine[] = [];
    let t = LEAD_IN;
    for (const l of lines) {
      markLine(l.index, 'active', 'generating…');
      const started = performance.now();
      const { audio: buf, cached } = await synthesize(l).catch(e => { markLine(l.index, 'err', 'failed'); throw e; });
      out.push({ ...l, start: t, end: t + buf.duration, audio: buf, wav: encodeWav(buf) });
      t += buf.duration + (l.pause ?? +ui.gap.value);
      markLine(l.index, '', `${buf.duration.toFixed(1)}s ${cached ? '(cached)' : `(${((performance.now() - started) / 1000).toFixed(1)}s)`}`);
    }
    timed = out;
    setReady(true);
    log(`Generated ${out.length} lines, total ${out.at(-1)!.end.toFixed(1)}s`);
  } catch (e) {
    log(e instanceof Error ? e.message : String(e));
  } finally {
    ui.gen.disabled = false;
  }
}

/**
 * Play the whole timeline, or one line (`only`). With a recorder, timeline 0 is the
 * moment recording starts, so SRT/timeline times match the video.
 * Resolves true if it played to the end, false if stopped.
 */
async function play(only?: number, recorder?: MediaRecorder): Promise<boolean> {
  if (!timed) return false;
  stopPlayback?.();
  await audio.ctx.resume();
  const lines = only === undefined ? timed
    : timed.filter(l => l.index === only).map(l => ({ ...l, start: 0, end: l.end - l.start }));
  await showActors(speakersOf(timed));
  await Promise.all([...stage.actors.values()].map(a => a.resetPose()));
  if (ui.layout.value === 'speaker') stage.visible = [lines[0].speaker];

  recorder?.start(250);
  const startAt = audio.ctx.currentTime + (recorder ? 0 : 0.15);
  let prev = -1;
  const playback = playTimeline(stage, audio, lines, startAt, {
    onLineStart: line => {
      if (ui.layout.value === 'speaker') stage.visible = [line.speaker];
      if (prev >= 0) markLine(prev, '');
      markLine(prev = line.index, 'active');
    },
  });
  stopPlayback = playback.stop;
  const completed = await playback.done;
  if (prev >= 0) markLine(prev, '');
  stopPlayback = null;
  return completed;
}

async function record() {
  const stream = new MediaStream([...ui.canvas.captureStream(60).getVideoTracks(), ...audio.recordDest.stream.getAudioTracks()]);
  // VP9/VP8 WebM keep the canvas alpha channel.
  const mime = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'].find(m => MediaRecorder.isTypeSupported(m)) ?? '';
  const recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 16_000_000 });
  const chunks: Blob[] = [];
  recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
  const stopped = new Promise(ok => { recorder.onstop = ok; });

  log(`Recording (${mime || 'default codec'})…`);
  const completed = await play(undefined, recorder);
  recorder.stop();
  await stopped;
  if (completed) await exportAll(new Blob(chunks, { type: mime || 'video/webm' }));
  else log('Recording stopped: nothing exported');
}

async function exportAll(video?: Blob) {
  if (!timed) return;
  const lines = timed;
  const dir = sessionName();
  const names = new Map([...chars.values()].map(c => [c.key, c.name]));
  const prores = ui.prores.value;
  const files: Array<[string, BodyInit, string?]> = [
    ['script.txt', ui.script.value],
    ...lines.map(l => [lineFileName(l), l.wav] as [string, BodyInit]),
    ['voice.wav', encodeWav(await mixdown(lines))],
    ['subtitles.srt', toSrt(lines, names, false)],
    ['subtitles_named.srt', toSrt(lines, names, true)],
    ['timeline.json', JSON.stringify(toTimeline(lines, {
      resolution: ui.res.value, background: ui.bg.value, layout: ui.layout.value, leadIn: LEAD_IN,
    }), null, 2)],
  ];
  if (video) files.push(['recording.webm', video, prores === 'off' ? '' : `&prores=${prores}`]);
  await Promise.all(files.map(([name, body, extra]) => save(dir, name, body, extra)));
  log(`Exported ${files.length} files to output/sessions/${dir}/`);
  if (video && prores !== 'off') log(`Writing recording.mov (ProRes 4444, ${prores} fps) in the background; it appears when done`);
}

function renderAssets() {
  const c = chars.get(ui.assetChar.value);
  if (!c) return;
  const chip = (label: string, insert: string) => {
    const s = document.createElement('span');
    s.textContent = label;
    s.onclick = () => {
      ui.script.setRangeText(insert, ui.script.selectionStart, ui.script.selectionEnd, 'end');
      ui.script.focus();
    };
    return s;
  };
  ui.expList.replaceChildren(...c.expressions.map(e => chip(e.name, `[${e.name}]`)));
  ui.motList.replaceChildren(...c.motions.filter(m => !m.name.endsWith('_lp'))
    .map(m => m.name.replace('_lv03', '')).map(n => chip(n, `(${n})`)));
}

async function init() {
  const saved: Record<string, string> = JSON.parse(localStorage.getItem('player.view') || '{}');
  for (const k of SETTINGS) if (saved[k] !== undefined) ui[k].value = saved[k];
  ui.script.value = localStorage.getItem('player.script') || SAMPLE;
  applySettings();

  const list: CharacterInfo[] = await (await fetch('/api/characters')).json();
  chars = new Map(list.filter(c => c.packageDir).map(c => [c.key, c]));
  for (const c of list) if (!c.packageDir) log(`${c.name}: no Live2D model imported (see README)`);
  ui.assetChar.replaceChildren(...[...chars.values()].map(c => new Option(`${c.name} (${c.key})`, c.key)));
  renderAssets();

  const { lines } = parsedScript();
  renderLines(lines);
  await showActors(speakersOf(lines));
  log(`Loaded ${chars.size} characters. Start the TTS server (start-tts.ps1), then Generate.`);
}

for (const k of SETTINGS) ui[k].addEventListener('input', () => {
  applySettings();
  if (timed && AUDIO_SETTINGS.has(k)) { timed = null; setReady(false); log('Settings changed: generate again'); }
  if (k === 'layout') void showActors(speakersOf(parsedScript().lines));
});
ui.script.addEventListener('input', () => {
  localStorage.setItem('player.script', ui.script.value);
  if (timed) { timed = null; setReady(false); }
});
ui.assetChar.onchange = renderAssets;
ui.gen.onclick = () => void generate();
ui.play.onclick = () => void play();
ui.stop.onclick = () => stopPlayback?.();
ui.exp.onclick = () => void exportAll().catch(e => log(String(e)));
ui.rec.onclick = async () => {
  setReady(false);
  await record().catch(e => log(String(e)));
  setReady(!!timed);
};

init().catch(e => log(`Init failed: ${e instanceof Error ? e.message : e}`));

// Handle for automated checks in dev builds.
if (import.meta.env.DEV) Object.assign(window, { __player: { stage, audio, timed: () => timed } });
