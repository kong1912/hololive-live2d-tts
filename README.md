# hololive-live2d-tts

Turn a script into hololive voices and talking Live2D characters, with editing-ready exports: transparent video, per-line audio and subtitles.

- **Voices**: local [GPT-SoVITS](https://github.com/RVC-Boss/GPT-SoVITS) (v2ProPlus). Voices are cloned zero-shot from a few seconds of reference audio, and fine-tuning is optional.
- **Animation**: the hololive Dreams Live2D models, imported from your own game install with [holopet](https://github.com/asamimei48/holopet)'s importer. Lip sync follows the generated audio, and each line can set an expression and a motion.
- **Exports**: ProRes 4444 / VP9 WebM with alpha, `voice.wav`, one WAV per line, SRT subtitles and a JSON timeline, all in the same time base.

Comes set up for **Ceres Fauna, Gawr Gura and Nanashi Mumei** (voice data: [Kit Lemonfoot's datasets](https://huggingface.co/datasets/Kit-Lemonfoot/LemonfootVoiceDatasets)). Other characters can be added in `config/voices.json`.

> Unofficial fan project, not affiliated with COVER Corporation. No models, voices or game assets are included. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Requirements

- Windows 10/11 with an NVIDIA GPU (8 GB VRAM is enough; tested on an RTX 5060 Laptop)
- [git](https://git-scm.com/), [uv](https://docs.astral.sh/uv/), [Node.js](https://nodejs.org/) 22+, [ffmpeg](https://ffmpeg.org/) on `PATH`
- hololive Dreams installed through Steam and launched once (for the Live2D models)
- About 15 GB of disk space

## Setup

```powershell
git clone https://github.com/kong1912/hololive-live2d-tts.git
cd hololive-live2d-tts
powershell -ExecutionPolicy Bypass -File scripts\setup.ps1
```

The script is safe to re-run; finished steps are skipped. It installs GPT-SoVITS with a Python 3.12 + CUDA 12.8 environment under `vendor/`, the pretrained models, the voice datasets under `data/`, the player's npm packages, and imports the Live2D models.

## Usage

```powershell
.\start-tts.ps1                     # GPT-SoVITS API on http://127.0.0.1:9880 (keep it open)
npm run dev --prefix player         # player on http://127.0.0.1:5180 (Chrome / Edge)
```

In the player: write a script, then **Generate voices → Preview → Record & export**.

### Script syntax

```
# speaker [expression] (motion) @lang +pause: text
gura [joy] (happy-01): A! Hello everyone!
mumei [shy] +1.5: Um... hi.
fauna @ja: こんにちは！
```

| Part | Meaning |
|---|---|
| `speaker` | A key in `config/voices.json` |
| `[expression]` | Prefix match, e.g. `joy` → `joy-01`. Browse them under *Script syntax & assets*. |
| `(motion)` | Prefix match, preferring medium intensity: `happy` → `happy-01_lv03` |
| `@lang` | Language for this line (`en`, `ja`, `zh`) |
| `+pause` | Seconds of silence after this line (default: *Gap*) |

A line without `speaker:` continues the previous one. `#` starts a comment.

### Exports (`output/sessions/<date_time>/`)

| File | Contents |
|---|---|
| `recording.mov` | ProRes 4444 with alpha, constant 30/60 fps, for DaVinci Resolve and other editors. Written in the background, about 1 GB per 25 s at 1080p30. |
| `recording.webm` | VP9 with alpha and voice: the browser's recording (variable frame rate) |
| `voice.wav` | Full voice mix |
| `lineNN_<speaker>.wav` | Each line on its own (normalized) |
| `subtitles.srt`, `subtitles_named.srt` | Subtitles, without and with speaker names |
| `timeline.json` | Speaker, text, expression, motion and start/end per line |

Time 0 is the moment recording starts, so the subtitles, timeline and WAVs line up with the video.

### Command-line tools (`scripts/`)

Run them with the GPT-SoVITS Python: `vendor\GPT-SoVITS\.venv\Scripts\python.exe scripts\<tool>.py`.

| Tool | Purpose |
|---|---|
| `say.py <voice> "text" [out.wav]` | One-off TTS |
| `pick_refs.py data/voices/<voice>` | List clean 3–10 s reference-clip candidates |
| `voice_eval.py refs <voice>` | Try reference clips and rank them by speaker similarity and ASR word error rate |
| `voice_eval.py model <voice> --gpt .. --sovits ..` | Score fine-tuned weights the same way |
| `finetune.py <voice>` | Fine-tune GPT-SoVITS on a voice dataset (stop the TTS server first) |

## Adding a character

1. Add an entry to `config/voices.json`: `model` is the 5-digit hololive Dreams character id (see `vendor\holopet\importer` `--cli --list`). `dataset` is a file name in Kit Lemonfoot's *Whisper Transcribed* folder. Alternatively, put your own `audios/` folder and `<voice>.txt` (`file.wav|Speaker|EN|text`) under `data/voices/<voice>/`.
2. Re-run `scripts\setup.ps1` to fetch the dataset and import the model.
3. Choose a reference clip: `voice_eval.py refs <voice>`, then copy the winner's `ref` and `prompt_text` into `voices.json`.

## Project layout

```
config/          voices.json (voice → model, reference clip), tts_infer.yaml (GPT-SoVITS)
player/          Vite + TypeScript player
  server/api.ts    dev-server API: characters, TTS proxy + cache, saving exports, ProRes conversion
  src/             UI (main.ts), stage rendering, playback, audio, script parser, exporters
  src/live2d/      Live2D wrapper vendored from holopet + Cubism Framework
  tests/           unit tests (npm test)
scripts/         setup, TTS client, reference selection, evaluation, fine-tuning
docs/            research notes
start-tts.ps1    starts the GPT-SoVITS API server
```

## Development

```powershell
cd player
npm run check   # TypeScript
npm test        # unit tests
```

## Credits

[GPT-SoVITS](https://github.com/RVC-Boss/GPT-SoVITS) · [holopet](https://github.com/asamimei48/holopet) by AsamiMei · voice datasets by [Kit Lemonfoot](https://huggingface.co/Kit-Lemonfoot) · [Live2D Cubism](https://www.live2d.com/)

## License

MIT for this project's code. Third-party parts keep their own licenses; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
