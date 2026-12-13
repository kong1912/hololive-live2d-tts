# Research: holopet + Hololive TTS

_2026-12-13_

## 1. holopet (asamimei48/holopet)

- **What it is:** a Windows Live2D desktop pet for **hololive Dreams** models. Built with Tauri 2 (Rust), React/TypeScript, WebGL and the Live2D Cubism Framework (vendored in `src/viewer/cubism/`). MIT licensed.
- **No assets in the repo.** A separate PySide6 importer (`importer/`) reads the local Steam install of hololive Dreams. It parses the `octocacheevai` manifest, pulls from the local cache or the official CDN, and writes:
  - `model/<5-digit-id>/<costume>/`: model3 / moc3 / textures / physics / motions
  - `model/<id>/shared/`: expressions, **voice WAVs**, BGM, `pet-combinations.json`
- **Combinations:** one combination is voice + motion + expression + Japanese text, taken from the game's master data (`CharacterVoice`, `LangCharacterVoice_Jpn`). Mio, for example, has 107 combinations.
- **Lip sync:** `PetApp.tsx` ~L536–652, `handlePlayVoice()`. Audio goes through a WebAudio `AnalyserNode`. Each frame it computes RMS → `(rms-0.012)*18` → smoothed → `model.setLipSyncValue()`. It is amplitude-based, so **any WAV works**, including TTS output.
- **Hook point for TTS:** `handlePlayVoice(file, { bytes, lipSync, isCurrent, onStarted })` already accepts raw audio bytes plus dialogue text. A TTS feature only has to produce WAV bytes and call this path. Motions and expressions are triggered the same way as combinations.
- **Advanced editor:** has a timeline with motion/expression/param keyframes over an audio waveform. This is useful as a model for the video-editing use case.
- **Not present:** no TTS, no LLM, no video/PNG-sequence export, no transcript/SRT output.

## 2. The TTS video (BV1Gvk4zpEyA, uploader 我也是个神人)

Its description says it is holopet plus an LLM plus TTS. It speaks Japanese, switches expressions based on what is being said, has a memory DB and idle self-talk, and uses a text box with no microphone. **The TTS engine and the LLM are not named, and no repo is linked.** It is most likely GPT-SoVITS or Style-Bert-VITS2 (see below), because those are the standard tools for JP VTuber voices.

## 3. Hololive TTS options

| Option | Type | Hololive voices available | Notes |
|---|---|---|---|
| **GPT-SoVITS** (RVC-Boss, MIT) | Text → speech, zero-shot from 3–10 s of reference audio, or fine-tuned from about 1 min | Any voice you have clean samples of. **The hololive Dreams voice lines that holopet extracts come with exact JP transcripts, so they make ideal reference/training data.** Kit Lemonfoot also has pre-trained models (Zeta, Calliope, Shiori). | JA/EN/ZH/KO. Has an HTTP API (`api_v2.py`). Runs well on 8 GB VRAM. **Recommended.** |
| **Hololive-Style-Bert-VITS2** (Kit Lemonfoot, HF Space) | Text → speech, pre-trained per-talent models | Many JP/EN members (Miko, Luna, Gura, Mumei, Chloe…) | Ready to use with no training needed. Has emotion/style control. The Style-Bert-VITS2 server has an HTTP API. |
| RVC / so-vits-svc (megaaziib, sail-rvc, Kit Lemonfoot) | Voice **conversion** (needs a source voice) | Many | Must be chained after a base TTS (e.g. Edge TTS → RVC). Lower quality for speech, so it is a fallback only. |

## 4. Proposed design (for discussion)

Because the goal is **video editing** and not a desktop pet, the tool should be a **script → render** pipeline:

1. **Input:** a script (lines of text, optional emotion/motion tags per line).
2. **TTS:** a local GPT-SoVITS (or SBV2) server synthesizes each line. The reference audio is chosen automatically from that character's game voice lines.
3. **Player/renderer:** a web page with Cubism (reusing holopet's viewer code) plays the model, lip-syncs to the generated audio and triggers the chosen motion/expression per line.
4. **Export:** WAV + **SRT/JSON transcript** with timings, and optionally a transparent PNG sequence / WebM-with-alpha (or green screen) for DaVinci Resolve.

Model assets come from holopet's importer, run against the local hololive Dreams install.

## 4b. Decision: GPT-SoVITS. Voices for Fauna / Gura / Mumei

The game's master data (`importer/data/master/Character.json`) still lists all three with costumes:
`chr-04004` Gawr Gura, `chr-04009` Ceres Fauna, `chr-04011` Nanashi Mumei. **The Live2D models should import, but there are no voice lines.**

- Kit Lemonfoot's pre-trained GPT-SoVITS models do **not** include any of the three. They cover Ame, Calli, Shiori, Zeta, Finana, Pippa, Dokibird, Mint, Maemi and Ashelia.
- **Kit-Lemonfoot/LemonfootVoiceDatasets** (HF dataset, not gated) has Whisper-transcribed clip sets:
  - `Whisper Transcribed/Hololive Production - Ceres Fauna.zip` (398 MB)
  - `Whisper Transcribed/Hololive Production - Gawr Gura.zip` (76 MB)
  - `Whisper Transcribed/Hololive Production - Nanashi Mumei.zip` (231 MB)
  - Their format is `file.wav|SPEAKER|LANG|text`, which is **the same as GPT-SoVITS's `.list` training format**. They can be used directly for fine-tuning, or a 3–10 s clip can be picked as a zero-shot reference.
  - The author asks for credit. The source audio is public YouTube; no license is stated.
- The Style-Bert-VITS2 model `SBV2_HoloHi` has all three as speakers (GawrGura=1, CeresFauna=4, NanashiMumei=5). It can serve as a fallback or comparison.

Plan per character:
1. **Zero-shot first:** pick a clean 3–10 s clip with its transcript as the reference. This needs no training.
2. **If quality is lacking, fine-tune** GPT-SoVITS (SoVITS and GPT stages) on the dataset. An 8 GB GPU can do it, at roughly 15–30 min per voice. Fauna's and Mumei's sets are large; Gura's is smaller.
3. Members who are in the game with voices use game voice lines as reference (they have exact JP transcripts).

All three are EN members, so synthesis will mostly be **English**. GPT-SoVITS v2+ supports EN.

## 5. Caveats

- Live2D models and voices belong to COVER Corp. Using them in a personal tool is fine. **Publishing videos with AI-cloned talent voices is a grey area.** No explicit COVER AI-voice rule was found (it was "still monitoring" as of Aug 2026), but voices must not be presented as the real talent. Label the output as AI-generated.
- The Live2D Cubism Core is proprietary (free for individuals and small businesses).

## Sources

- https://github.com/asamimei48/holopet
- https://www.bilibili.com/video/BV1w8kvzZEGf, https://www.bilibili.com/video/BV1Gvk4zpEyA
- https://huggingface.co/Kit-Lemonfoot/kitlemonfoot_gptsovits_models
- https://huggingface.co/spaces/Kit-Lemonfoot/Hololive-Style-Bert-VITS2
- https://huggingface.co/spaces/megaaziib/hololive-rvc-models-v2
- https://huggingface.co/sail-rvc/Gawr_Gura__Hololive_EN__RVC_v1
- https://cover-corp.com/en/news/detail/20231115-02
- https://www.4gamers.com.tw/news/detail/73553/cover-responds-to-hololive-generative-ai-fan-art
