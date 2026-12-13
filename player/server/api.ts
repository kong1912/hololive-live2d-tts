// Dev-server API for the player (runs inside Vite's Node process).
//   GET  /api/characters        voices.json entries + each model's motions/expressions
//   POST /api/tts               {voice, text, lang?, speed?} -> audio/wav (cached on disk)
//   POST /api/save?dir=&name=   raw body -> output/sessions/<dir>/<name>
//   GET  /models/<id>/...       files from vendor/holopet/model
//   GET  /api/emotions          config/emotions.json (emotion tag -> expression/motion)
//   POST /api/render/file?name= raw body -> <render out>/<name>        (batch renderer)
//   POST /api/render/start      {name,width,height,fps}: start an ffmpeg encode to <render out>/<name>
//   POST /api/render/frames     raw RGBA frames (bottom-up, premultiplied) appended to the encode
//   POST /api/render/end        finish the encode
// <render out> is $PLAYER_RENDER_OUT (set by scripts/render.mjs) or output/renders.
import type { Plugin } from 'vite';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync, createReadStream } from 'node:fs';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { join, resolve, sep, extname } from 'node:path';

const ROOT = resolve(__dirname, '..', '..');
const MODEL_ROOT = join(ROOT, 'vendor', 'holopet', 'model');
const VOICES = join(ROOT, 'config', 'voices.json');
const CACHE = join(ROOT, 'output', 'cache');
const SESSIONS = join(ROOT, 'output', 'sessions');
const RENDER_OUT = resolve(process.env.PLAYER_RENDER_OUT || join(ROOT, 'output', 'renders'));
const EMOTIONS = join(ROOT, 'config', 'emotions.json');
const TTS_BASE = process.env.TTS_URL || 'http://127.0.0.1:9880';

type Voice = {
  name: string; model: string; ref_audio: string; prompt_text: string; prompt_lang: string;
  /** Optional fine-tuned weights (paths relative to the repo root). */
  gpt_weights?: string; sovits_weights?: string;
};

const MIME: Record<string, string> = { '.json': 'application/json', '.png': 'image/png', '.moc3': 'application/octet-stream', '.wav': 'audio/wav' };

function readVoices(): Record<string, Voice> {
  return JSON.parse(readFileSync(VOICES, 'utf-8'));
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((ok, fail) => {
    const chunks: Buffer[] = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => ok(Buffer.concat(chunks)));
    req.on('error', fail);
  });
}

function sendJson(res: ServerResponse, status: number, data: unknown) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(data));
}

/** Resolve a path under base, refusing anything that escapes it. */
function safeJoin(base: string, rel: string): string | null {
  const full = resolve(base, rel);
  return full === base || full.startsWith(base + sep) ? full : null;
}

function listCharacters() {
  const voices = readVoices();
  return Object.entries(voices).map(([key, v]) => {
    const charDir = join(MODEL_ROOT, v.model);
    const outfits = existsSync(charDir) ? readdirSync(charDir).filter(d => d !== 'shared' && statSync(join(charDir, d)).isDirectory()) : [];
    const outfit = outfits[0] ?? null;
    const strip = (f: string, prefix: string, suffix: string) => f.replace(prefix, '').replace(suffix, '');
    const motions = outfit ? readdirSync(join(charDir, outfit, 'motions')).filter(f => f.endsWith('.motion3.json')) : [];
    const expDir = outfit ? join(charDir, outfit, 'expressions') : '';
    const expressions = outfit && existsSync(expDir) ? readdirSync(expDir).filter(f => f.endsWith('.exp3.json')) : [];
    return {
      key, name: v.name, model: v.model, outfit,
      packageDir: outfit ? `/models/${v.model}/${outfit}` : null,
      modelJson: outfit ? `${outfit}.model3.json` : null,
      motions: motions.map(f => ({ file: `motions/${f}`, name: strip(f, 'live2d_mot_', '.motion3.json') })),
      expressions: expressions.map(f => ({ file: `expressions/${f}`, name: strip(f, 'live2d_exp_', '.exp3.json').replace(/_\d{5}_\d{3}$/, '') })),
    };
  });
}

/** Base GPT-SoVITS weights, used for voices without (or with missing) fine-tuned weights. */
const BASE_WEIGHTS = {
  gpt: join(ROOT, 'vendor/GPT-SoVITS/GPT_SoVITS/pretrained_models/s1v3.ckpt'),
  sovits: join(ROOT, 'vendor/GPT-SoVITS/GPT_SoVITS/pretrained_models/v2Pro/s2Gv2ProPlus.pth'),
};

function weightsFor(v: Voice) {
  const pick = (p: string | undefined, base: string) => {
    const full = p ? resolve(ROOT, p) : base;
    if (p && !existsSync(full)) console.warn(`[player] ${full} not found, using base weights`);
    return existsSync(full) ? full : base;
  };
  return { gpt: pick(v.gpt_weights, BASE_WEIGHTS.gpt), sovits: pick(v.sovits_weights, BASE_WEIGHTS.sovits) };
}

// The GPT-SoVITS server holds one model at a time: switch only when the voice needs other weights.
let loaded = { gpt: '', sovits: '' };
async function useWeights(w: { gpt: string; sovits: string }) {
  for (const kind of ['gpt', 'sovits'] as const) {
    if (loaded[kind] === w[kind]) continue;
    const res = await fetch(`${TTS_BASE}/set_${kind}_weights?weights_path=${encodeURIComponent(w[kind])}`);
    if (!res.ok) throw new Error(`GPT-SoVITS could not load ${w[kind]}: ${await res.text()}`);
    loaded[kind] = w[kind];
  }
}

// Requests are serialized because weight switching is global to the server.
let queue: Promise<unknown> = Promise.resolve();
function synthesize(body: { voice: string; text: string; lang?: string; speed?: number }) {
  const job = queue.then(() => synthesizeNow(body));
  queue = job.catch(() => undefined);
  return job;
}

async function synthesizeNow(body: { voice: string; text: string; lang?: string; speed?: number }) {
  const v = readVoices()[body.voice];
  if (!v) throw new Error(`Unknown voice "${body.voice}"`);
  const weights = weightsFor(v);
  const payload = {
    text: body.text, text_lang: body.lang || 'en',
    ref_audio_path: resolve(ROOT, v.ref_audio), prompt_text: v.prompt_text, prompt_lang: v.prompt_lang,
    text_split_method: 'cut5', speed_factor: body.speed ?? 1.0, media_type: 'wav',
  };
  const key = createHash('sha1').update(JSON.stringify({ payload, weights })).digest('hex').slice(0, 16);
  const file = join(CACHE, `${body.voice}-${key}.wav`);
  if (existsSync(file)) return { file, cached: true };
  await useWeights(weights);
  const res = await fetch(`${TTS_BASE}/tts`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  if (!res.ok) throw new Error(`GPT-SoVITS ${res.status}: ${await res.text()}`);
  mkdirSync(CACHE, { recursive: true });
  writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  return { file, cached: false };
}

/**
 * Browser WebM is variable-frame-rate VP9 with alpha, which editors (DaVinci Resolve) handle poorly.
 * Write a constant-frame-rate ProRes 4444 .mov with alpha next to it, in the background.
 * Output goes to <name>.mov.part and is renamed when ffmpeg finishes.
 */
function convertToProRes(webm: string, fps: number) {
  const mov = webm.replace(/\.webm$/, '.mov');
  const part = `${mov}.part`;
  const ff = spawn('ffmpeg', ['-v', 'error', '-y', '-c:v', 'libvpx-vp9', '-i', webm, '-r', String(fps),
    '-c:v', 'prores_ks', '-profile:v', '4444', '-pix_fmt', 'yuva444p10le', '-c:a', 'pcm_s16le', '-f', 'mov', part]);
  let err = '';
  ff.stderr.on('data', d => { err += d; });
  ff.on('error', e => console.error(`[player] ffmpeg not available: ${e.message}`));
  ff.on('close', code => {
    if (code === 0) { renameSync(part, mov); console.log(`[player] wrote ${mov}`); }
    else console.error(`[player] ProRes conversion failed (${code}): ${err}`);
  });
}

/** One frame-by-frame encode at a time: raw RGBA frames in, VP9 WebM with alpha out. */
let encode: { proc: ChildProcessWithoutNullStreams; out: string; done: Promise<void> } | null = null;

function startEncode(name: string, width: number, height: number, fps: number) {
  if (encode) encode.proc.kill();
  mkdirSync(RENDER_OUT, { recursive: true });
  const out = safeJoin(RENDER_OUT, name);
  if (!out) throw new Error('bad output name');
  const proc = spawn('ffmpeg', ['-v', 'error', '-y',
    '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${width}x${height}`, '-r', String(fps), '-i', 'pipe:0',
    // WebGL rows are bottom-up and premultiplied; WebM alpha wants straight alpha.
    '-vf', 'vflip,unpremultiply=inplace=1',
    '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-b:v', '0', '-crf', '26', '-row-mt', '1', '-deadline', 'good',
    '-cpu-used', '4', '-auto-alt-ref', '0', out]);
  let err = '';
  proc.stderr.on('data', d => { err += d; });
  const done = new Promise<void>((ok, fail) => proc.on('close', code => code === 0 ? ok() : fail(new Error(`ffmpeg ${code}: ${err}`))));
  done.catch(() => undefined);
  encode = { proc, out, done };
}

export function playerApi(): Plugin {
  return {
    name: 'player-api',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url || '/', 'http://local');
        try {
          if (url.pathname.startsWith('/models/')) {
            const file = safeJoin(MODEL_ROOT, decodeURIComponent(url.pathname.slice('/models/'.length)));
            if (!file || !existsSync(file) || !statSync(file).isFile()) return sendJson(res, 404, { error: 'not found' });
            res.setHeader('Content-Type', MIME[extname(file)] || 'application/octet-stream');
            return createReadStream(file).pipe(res);
          }
          if (url.pathname === '/api/characters' && req.method === 'GET') {
            return sendJson(res, 200, listCharacters());
          }
          if (url.pathname === '/api/tts' && req.method === 'POST') {
            const body = JSON.parse((await readBody(req)).toString('utf-8'));
            const { file, cached } = await synthesize(body);
            res.setHeader('Content-Type', 'audio/wav');
            res.setHeader('X-TTS-Cached', String(cached));
            return createReadStream(file).pipe(res);
          }
          if (url.pathname === '/api/emotions' && req.method === 'GET') {
            return sendJson(res, 200, existsSync(EMOTIONS) ? JSON.parse(readFileSync(EMOTIONS, 'utf-8')) : {});
          }
          if (url.pathname === '/api/render/file' && req.method === 'POST') {
            const out = safeJoin(RENDER_OUT, url.searchParams.get('name') || '');
            if (!out) return sendJson(res, 400, { error: 'bad name' });
            mkdirSync(RENDER_OUT, { recursive: true });
            writeFileSync(out, await readBody(req));
            return sendJson(res, 200, { path: out });
          }
          if (url.pathname === '/api/render/start' && req.method === 'POST') {
            const { name, width, height, fps } = JSON.parse((await readBody(req)).toString('utf-8'));
            startEncode(name, width, height, fps);
            return sendJson(res, 200, { ok: true });
          }
          if (url.pathname === '/api/render/frames' && req.method === 'POST') {
            if (!encode) return sendJson(res, 409, { error: 'no encode in progress' });
            const data = await readBody(req);
            if (!encode.proc.stdin.write(data)) await new Promise(ok => encode!.proc.stdin.once('drain', ok));
            return sendJson(res, 200, { ok: true });
          }
          if (url.pathname === '/api/render/end' && req.method === 'POST') {
            if (!encode) return sendJson(res, 409, { error: 'no encode in progress' });
            const job = encode;
            encode = null;
            job.proc.stdin.end();
            await job.done;
            return sendJson(res, 200, { path: job.out });
          }
          if (url.pathname === '/api/save' && req.method === 'POST') {
            const dir = (url.searchParams.get('dir') || 'session').replace(/[^\w.-]/g, '_');
            const name = (url.searchParams.get('name') || 'file').replace(/[^\w.-]/g, '_');
            const outDir = join(SESSIONS, dir);
            mkdirSync(outDir, { recursive: true });
            writeFileSync(join(outDir, name), await readBody(req));
            const prores = url.searchParams.get('prores');
            if (name.endsWith('.webm') && prores) convertToProRes(join(outDir, name), Number(prores) || 30);
            return sendJson(res, 200, { path: join(outDir, name) });
          }
        } catch (err) {
          return sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
        }
        next();
      });
    },
  };
}
