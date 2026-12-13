#!/usr/bin/env node
// Batch-render voiceover segments to WAV + transparent Live2D WebM, headless.
//
//   npm run render --prefix player -- <segments.json|script.txt> [options]
//
// Input: JSON array (or {segments:[...]}) of {id, text, emotion?, expression?, motion?, lang?},
//        or a .txt file where each blank-line-separated paragraph is one segment.
// Output (--out, default output/renders/<input name>/):
//   <id>.wav    voice, padded so it lines up 1:1 with the video
//   <id>.webm   VP9 with alpha, constant frame rate (omitted with --audio-only)
//   manifest.json  per segment: text, emotion, expression, motion, files, duration, speechStart/End
//
// Options:
//   --voice fauna        voice key from config/voices.json
//   --out <dir>          output folder
//   --size 712x860       video size (2x of a 356x430 picture-in-picture)
//   --fps 60
//   --framing bust|full  camera preset; fine-tune with --zoom / --offset-y
//   --pad 0.3,0.5        idle seconds before,after speech
//   --speed 1.0          speech speed
//   --only id1,id2       render just these segments
//   --audio-only         WAV + manifest only (fast)
//   --show               open a visible browser window (debugging)
//
// Starts its own Vite server and headless Microsoft Edge, and the GPT-SoVITS server if it is not running.
import { spawn, execSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PLAYER = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = resolve(PLAYER, '..');
const TTS = 'http://127.0.0.1:9880';
const FRAMING = { bust: { zoom: 2.1, offsetY: -1.05 }, full: { zoom: 1, offsetY: 0 } };

function parseArgs(argv) {
  const opts = { voice: 'fauna', size: '712x860', fps: '60', framing: 'bust', pad: '0.3,0.5', speed: '1' };
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { pos.push(a); continue; }
    const key = a.slice(2).replace(/-(\w)/g, (_, c) => c.toUpperCase());
    if (key === 'audioOnly' || key === 'show') opts[key] = true;
    else opts[key] = argv[++i];
  }
  if (!pos[0]) { console.error(readFileSync(fileURLToPath(import.meta.url), 'utf-8').split('\n').filter(l => l.startsWith('//')).join('\n')); process.exit(1); }
  return { input: resolve(pos[0]), opts };
}

function loadSegments(file) {
  const raw = readFileSync(file, 'utf-8');
  let list;
  if (extname(file) === '.json') {
    const data = JSON.parse(raw);
    list = Array.isArray(data) ? data : data.segments ?? data.lines ?? [];
  } else {
    list = raw.split(/\r?\n\s*\r?\n/).map(p => p.replace(/\s+/g, ' ').trim()).filter(Boolean).map(text => ({ text }));
  }
  return list.map((s, i) => ({
    id: String(s.id ?? `seg_${String(i + 1).padStart(3, '0')}`).replace(/[^\w.-]/g, '_'),
    text: String(s.text ?? s.voiceover ?? s.narration ?? s.line ?? '').trim(),
    emotion: s.emotion, expression: s.expression, motion: s.motion, lang: s.lang,
  })).filter(s => s.text);
}

async function ttsUp() {
  try { return (await fetch(`${TTS}/docs`)).ok; } catch { return false; }
}

/** Start start-tts.ps1 if the GPT-SoVITS server is down; returns a stop function (no-op if it was already running). */
async function ensureTts() {
  if (await ttsUp()) return () => {};
  console.log('Starting the GPT-SoVITS server (start-tts.ps1)...');
  const proc = spawn('powershell', ['-ExecutionPolicy', 'Bypass', '-File', join(ROOT, 'start-tts.ps1')], { stdio: 'ignore', windowsHide: true });
  for (let t = 0; t < 180 && !(await ttsUp()); t++) {
    if (proc.exitCode !== null) throw new Error('start-tts.ps1 exited; is GPT-SoVITS installed (scripts/setup.ps1)?');
    await new Promise(r => setTimeout(r, 1000));
  }
  if (!(await ttsUp())) throw new Error('GPT-SoVITS server did not start within 3 minutes');
  return () => { try { execSync(`taskkill /T /F /PID ${proc.pid}`, { stdio: 'ignore' }); } catch { /* already gone */ } };
}

async function main() {
  const { input, opts } = parseArgs(process.argv.slice(2));
  const segments = loadSegments(input);
  if (opts.only) {
    const keep = new Set(opts.only.split(','));
    segments.splice(0, segments.length, ...segments.filter(s => keep.has(s.id)));
  }
  if (!segments.length) throw new Error(`No segments with text in ${input}`);
  const out = resolve(opts.out ?? join(ROOT, 'output', 'renders', basename(input, extname(input))));
  mkdirSync(out, { recursive: true });
  process.env.PLAYER_RENDER_OUT = out; // read by server/api.ts when Vite loads the config

  const [width, height] = opts.size.split('x').map(Number);
  const framing = FRAMING[opts.framing] ?? FRAMING.bust;
  const [padStart, padEnd] = opts.pad.split(',').map(Number);
  const options = {
    voice: opts.voice, width, height, fps: Number(opts.fps), speed: Number(opts.speed), padStart, padEnd,
    zoom: opts.zoom ? Number(opts.zoom) : framing.zoom, offsetY: opts.offsetY ? Number(opts.offsetY) : framing.offsetY,
    video: !opts.audioOnly,
  };

  const stopTts = await ensureTts();
  const { createServer } = await import('vite');
  const server = await createServer({ root: PLAYER, configFile: join(PLAYER, 'vite.config.ts'), server: { port: 0, strictPort: false }, logLevel: 'error' });
  await server.listen();
  const url = server.resolvedUrls.local[0];
  const { chromium } = await import('playwright-core');
  const browser = await chromium.launch({ channel: 'msedge', headless: !opts.show, args: ['--use-angle=d3d11', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] });
  try {
    const page = await browser.newPage();
    page.on('console', m => console.log(m.text()));
    page.on('pageerror', e => console.error('page error:', e.message));
    await page.goto(`${url}render.html`);
    await page.waitForFunction(() => 'renderBatch' in window, null, { timeout: 60_000 });
    console.log(`Rendering ${segments.length} segment(s) with ${opts.voice} -> ${out}`);
    const t0 = Date.now();
    const manifest = await page.evaluate(job => window.renderBatch(job), { segments, options });
    writeFileSync(join(out, 'manifest.json'), JSON.stringify({ voice: opts.voice, ...options, segments: manifest }, null, 2));
    const total = manifest.reduce((s, m) => s + m.duration, 0);
    console.log(`Done: ${manifest.length} segments, ${total.toFixed(1)}s of video in ${((Date.now() - t0) / 1000).toFixed(0)}s -> ${join(out, 'manifest.json')}`);
  } finally {
    await browser.close();
    await server.close();
    stopTts();
  }
}

main().catch(e => { console.error(e.message ?? e); process.exit(1); });
