# AGENTS.md: using hololive-live2d-tts from other agents

This repo makes **hololive voiceovers with a talking Live2D character**. Other projects (e.g. a Remotion video) should use it through the **batch renderer CLI** below. Do not drive the browser UI.

## Render a voiceover (the main entry point)

```powershell
npm run render --prefix <repo>/player -- <segments.json> --voice fauna --out <your-project>/public/live2d
```

It starts everything it needs: GPT-SoVITS (if not running), a Vite server and headless Edge. It finishes when all segments are written. On this machine (RTX 5060 Laptop) it takes about 5–8 s of wall time per segment.

### Input: `segments.json`

```json
{ "segments": [
  { "id": "ch01_01", "emotion": "friendly", "text": "Welcome to the tutorial!" },
  { "id": "ch01_02", "emotion": "excited",  "text": "Let's get started." }
] }
```

- `id`: file name stem (`[A-Za-z0-9_.-]`). Optional; defaults to `seg_001`, …
- `text` (also accepted: `voiceover`, `narration`, `line`): what is spoken. Plain sentences. Write numbers and symbols the way they are said ("version two point one", not "v2.1"; "Control S", not "Ctrl+S").
- `emotion`: one of `neutral friendly happy excited cheer proud thinking warning surprised sad shy` (see `config/emotions.json`). It sets the face and body motion, not the voice tone.
- `expression` / `motion`: optional overrides by asset name (prefix match, e.g. `joy-01`, `happy-01`).
- `lang`: `en` (default), `ja` or `zh`.
- A bare array `[...]` is also accepted, as is a `.txt` file where each blank-line-separated paragraph is one segment.

### Output (in `--out`)

| File | Content |
|---|---|
| `<id>.wav` | Voice, mono 32 kHz. Padded with silence so it lines up 1:1 with the video |
| `<id>.webm` | VP9 **with alpha**, constant 60 fps, default 712×860 (2× a 356×430 picture-in-picture), bust framing. No audio track: play the WAV |
| `manifest.json` | Per segment: `id, text, emotion, expression, motion, wav, video, duration, speechStart, speechEnd` (seconds) |

`speechStart`/`speechEnd` give where the voice is inside the padded clip, for subtitle timing.

### Options

`--voice fauna|fauna_stream|gura|mumei|shiori` (`fauna` is trained on a calm book-reading stream, best for narration; `fauna_stream` is the earlier, chattier stream-trained voice) · `--size 712x860` · `--fps 60` · `--framing bust|full` (`--zoom`, `--offset-y` to fine-tune) · `--pad 0.3,0.5` (idle seconds before,after speech) · `--speed 1.0` · `--only id1,id2` (re-render some) · `--audio-only` (WAV + manifest, much faster) · `--show` (visible browser, debugging)

Re-rendering is safe: files are overwritten. TTS results are cached by text + voice, so re-rendering unchanged text is fast.

## Other entry points

- One line, audio only: `<repo>/vendor/GPT-SoVITS/.venv/Scripts/python.exe <repo>/scripts/say.py fauna "text" out.wav` (TTS server must be running: `<repo>/start-tts.ps1`).
- HTTP while the player dev server runs (`npm run dev --prefix player`): `POST http://127.0.0.1:5180/api/tts {"voice":"fauna","text":"..."}` returns WAV.

## Rules

- **One GPU job at a time.** Don't render while a fine-tune (`scripts/finetune.py`) or dataset build (`scripts/build_dataset.py`) is running; check with the user if unsure. Fine-tuning needs the TTS server stopped.
- Don't edit `config/voices.json`, `config/tts_infer.yaml` or `vendor/`; those are the voice models. `config/emotions.json` may be tuned.
- The voices are AI clones of real talents (COVER Corp.). Label videos as AI-generated voices; never present them as the talent's real speech.
- If rendering fails with "GPT-SoVITS server did not start" or "no Live2D model", the setup is incomplete (`scripts/setup.ps1`); report it instead of working around it.
