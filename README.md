# hololive-live2d-tts

Turn a script into hololive voices and talking Live2D characters, with editing-ready exports: transparent video, per-line audio and subtitles.

- **Voices**: local [GPT-SoVITS](https://github.com/RVC-Boss/GPT-SoVITS) (v2ProPlus). Voices are cloned zero-shot from a few seconds of reference audio, and fine-tuning is optional.
- **Animation**: the hololive Dreams Live2D models, imported from your own game install with [holopet](https://github.com/asamimei48/holopet)'s importer. Lip sync follows the generated audio, and each line can set an expression and a motion.
- **Exports**: ProRes 4444 / VP9 WebM with alpha, `voice.wav`, one WAV per line, SRT subtitles and a JSON timeline, all in the same time base.

Comes set up for **Ceres Fauna, Gawr Gura, Nanashi Mumei and Shiori Novella** (voice data: [Kit Lemonfoot's datasets](https://huggingface.co/datasets/Kit-Lemonfoot/LemonfootVoiceDatasets)). Other characters can be added in `config/voices.json`.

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

### Batch rendering for video projects (headless)

For voiceovers in another project (Remotion, a video editor), render segments without the UI:

```powershell
npm run render --prefix player -- segments.json --voice fauna --out ..\my-video\public\live2d
```

`segments.json` is a list of `{id, text, emotion}`. Each segment becomes `<id>.wav` plus `<id>.webm` (VP9 with alpha, 60 fps, bust framing for a picture-in-picture), and `manifest.json` records durations and speech timing. Rendering is frame by frame, not a real-time recording, so frames are exact and lip sync follows the audio. It uses Microsoft Edge (preinstalled on Windows) headless and starts the TTS server if needed. **[AGENTS.md](AGENTS.md)** has the full format; point other coding agents at it.

### Command-line tools (`scripts/`)

Run them with the GPT-SoVITS Python: `vendor\GPT-SoVITS\.venv\Scripts\python.exe scripts\<tool>.py`.

| Tool | Purpose |
|---|---|
| `say.py <voice> "text" [out.wav]` | One-off TTS |
| `pick_refs.py data/voices/<voice>` | List clean 3–10 s reference-clip candidates |
| `voice_eval.py refs <voice>` | Try reference clips and rank them by speaker similarity and ASR word error rate |
| `voice_eval.py model <voice> --gpt .. --sovits ..` | Score fine-tuned weights the same way |
| `finetune.py <voice>` | Fine-tune GPT-SoVITS on a voice dataset (stop the TTS server first; see below) |
| `build_dataset.py <name> --voice <voice> <YouTube URL or file>...` | Build a training dataset from streams: download (original-language track), remove BGM, slice, transcribe, filter by speaker similarity / laughter / ASR confidence |
| `laughter.py dataset <voice>` | Score laughter in every clip of a dataset |

## Adding a character

1. Add an entry to `config/voices.json`: `model` is the 5-digit hololive Dreams character id (see `vendor\holopet\importer` `--cli --list`). `dataset` is a file name in Kit Lemonfoot's *Whisper Transcribed* folder. Alternatively, put your own `audios/` folder and `<voice>.txt` (`file.wav|Speaker|EN|text`) under `data/voices/<voice>/`.
2. Re-run `scripts\setup.ps1` to fetch the dataset and import the model.
3. Choose a reference clip: `voice_eval.py refs <voice>`, then copy the winner's `ref` and `prompt_text` into `voices.json`.

## Improving a voice

Zero-shot cloning depends heavily on the reference clip. Fine-tuning on the dataset helps much more. Measured on 3 test sentences: speaker similarity is the cosine to the real voice (ERes2NetV2), and WER is the word error rate from Whisper.

Results as similarity / WER. "Fine-tuned" means SoVITS 8 epochs + GPT 15 epochs with this repo's `finetune.py`.

| Voice (clips) | Zero-shot, hand-picked ref | Zero-shot, best ref | Fine-tuned | Train time* |
|---|---|---|---|---|
| Gura (340) | 0.743 / 9% | 0.786 / 0% | **0.892 / 3%** | ~6 min |
| Fauna (1,414) | 0.798 / 3% | 0.819 / 0% | **0.871 / 3%** | ~45 min |
| Fauna, reading stream (894, now the default `fauna`) | – | – | 0.854 / 3% (calmer narration; scored against her stream voice) | ~90 min |
| Mumei (951) | 0.655 / 50% | 0.856 / 5% | **0.860 / 5%** | ~25 min |
| Shiori (1,049) | – | 0.788 / 0% | **0.868 / 6%** | ~35 min |

\*RTX 5060 Laptop (8 GB). For comparison, Kit Lemonfoot's older pre-trained Shiori GPT-SoVITS model scored 0.846 / 25% on the same test.

Pick the reference again after fine-tuning (`voice_eval.py refs` uses the voice's current weights). For Shiori, the best base-model reference gave 12% WER with the fine-tuned model, and a different clip brought it down to 6%.

1. **Choose a reference**: `voice_eval.py refs <voice>` tries the most typical clean clips and writes `output/voice_eval/<voice>/refs_ranking.json`. Put the winner's `ref` and `prompt_text` into `voices.json`.
2. **Fine-tune**: stop the TTS server, then run `finetune.py <voice>`. It prepares features (cached under `vendor/GPT-SoVITS/logs/<voice>`) and trains both models.
3. **Score and enable**: restart the server, run `voice_eval.py model <voice> --gpt <ckpt> --sovits <pth>`, then set the best pair in `voices.json`:
   ```json
   "gpt_weights": "vendor/GPT-SoVITS/GPT_weights_v2ProPlus/gura-e15.ckpt",
   "sovits_weights": "vendor/GPT-SoVITS/SoVITS_weights_v2ProPlus/gura_e8_s696.pth"
   ```
   The player switches the server's weights per speaker. If the files are missing (e.g. a fresh clone), the voice falls back to the base model.

## Project layout

```
config/          voices.json (voice → model, reference clip, weights), emotions.json (emotion → face/motion),
                 tts_infer.yaml (GPT-SoVITS base config)
player/          Vite + TypeScript player
  server/api.ts    dev-server API: characters, TTS proxy + cache, saving exports, ProRes conversion
  src/             UI (main.ts), stage rendering, playback, audio, script parser, exporters,
                   render.ts (offline batch renderer behind render.html)
  scripts/render.mjs  headless batch-render CLI (npm run render)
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
