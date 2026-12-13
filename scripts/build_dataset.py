"""Build a GPT-SoVITS training dataset from YouTube streams (or local audio files).

  vendor/GPT-SoVITS/.venv/Scripts/python.exe scripts/build_dataset.py <out_name> --voice <voice> <url-or-file>...
  e.g. scripts/build_dataset.py fauna_read --voice fauna https://www.youtube.com/watch?v=g_tJQxpTAsw

Stages (each cached under data/raw/<out_name>/, so re-runs resume and adding a URL only processes the new one):
  1. download   yt-dlp, audio only
  2. chunk      10-minute 44.1 kHz stereo WAVs
  3. separate   BS-RoFormer vocal separation (removes BGM / ambience)
  4. slice      cut at pauses into clips, 32 kHz mono
  5. transcribe faster-whisper large-v3-turbo (GPU)
  6. filter     length, ASR confidence, speaking rate, speaker similarity to --voice's dataset, laughter
Output: data/voices/<out_name>/audios/*.wav + <out_name>.txt (file|Speaker|LANG|text) + report.json
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
GSV = ROOT / "vendor" / "GPT-SoVITS"
sys.path[:0] = [str(Path(__file__).parent), str(GSV), str(GSV / "tools"), str(GSV / "tools" / "uvr5")]

import numpy as np  # noqa: E402
import soundfile as sf  # noqa: E402
import torch  # noqa: E402

# ctranslate2 (faster-whisper) finds CUDA via PyTorch's bundled cuBLAS/cuDNN.
_TORCH_LIB = Path(torch.__file__).parent / "lib"
os.add_dll_directory(str(_TORCH_LIB))
os.environ["PATH"] = f"{_TORCH_LIB}{os.pathsep}{os.environ['PATH']}"

SEPARATOR = "model_bs_roformer_ep_317_sdr_12.9755"
ASR_MODEL = "large-v3-turbo"
CHUNK_SECONDS = 600


def log(msg: str):
    print(msg, flush=True)


def stage_download(sources: list[str], raw: Path) -> list[Path]:
    out = []
    for src in sources:
        if Path(src).is_file():
            out.append(Path(src))
            continue
        vid = re.search(r"(?:v=|youtu\.be/)([\w-]{11})", src)
        name = vid.group(1) if vid else re.sub(r"\W", "_", src)[-40:]
        existing = list((raw / "download").glob(f"{name}.*"))
        if existing:
            out.append(existing[0])
            continue
        log(f"[download] {src}")
        (raw / "download").mkdir(parents=True, exist_ok=True)
        target = str(raw / "download" / f"{name}.%(ext)s")
        # Many videos carry YouTube auto-dubbed tracks: insist on the original language.
        # Direct (DASH) downloads sometimes get HTTP 403; the HLS stream of the same track usually works.
        for fmt in ("ba[format_note*=original][protocol^=http]", "ba[format_note*=original][protocol*=m3u8]", "ba"):
            if subprocess.run(["yt-dlp", "--no-warnings", "-q", "-f", fmt, "-o", target, src]).returncode == 0:
                break
            log(f"[download] format '{fmt}' failed, trying the next one")
        else:
            raise RuntimeError(f"could not download {src}")
        out.append(next(f for f in (raw / "download").glob(f"{name}.*") if not f.name.endswith(".part")))
    return out


def stage_chunk(files: list[Path], raw: Path) -> list[Path]:
    d = raw / "chunks"
    d.mkdir(parents=True, exist_ok=True)
    for f in files:
        if not list(d.glob(f"{f.stem}_*.wav")):
            log(f"[chunk] {f.name}")
            subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(f), "-vn", "-ac", "2", "-ar", "44100", "-f", "segment",
                            "-segment_time", str(CHUNK_SECONDS), str(d / f"{f.stem}_%03d.wav")], check=True)
    return sorted(c for f in files for c in d.glob(f"{f.stem}_*.wav"))


def stage_separate(chunks: list[Path], raw: Path) -> list[Path]:
    vocals, others = raw / "vocals", raw / "_others"
    todo = [c for c in chunks if not (vocals / f"{c.stem}_vocals.wav").exists()]
    if todo:
        from bsroformer import Roformer_Loader

        w = GSV / "tools/uvr5/uvr5_weights"
        sep = Roformer_Loader(str(w / f"{SEPARATOR}.ckpt"), str(w / f"{SEPARATOR}.yaml"), "cuda", True)
        for i, c in enumerate(todo):
            log(f"[separate] {i + 1}/{len(todo)} {c.name}")
            sep._path_audio_(str(c), str(others), str(vocals), "wav")
        del sep
        torch.cuda.empty_cache()
        shutil.rmtree(others, ignore_errors=True)
    return [vocals / f"{c.stem}_vocals.wav" for c in chunks]


def stage_slice(vocal_files: list[Path], raw: Path) -> list[Path]:
    import librosa
    from slicer2 import Slicer

    d = raw / "clips"
    d.mkdir(parents=True, exist_ok=True)
    # min_length 4 s / max_sil_kept 0.5 s: sentence-sized clips with tight silences
    slicer = Slicer(sr=32000, threshold=-34, min_length=4000, min_interval=300, hop_size=10, max_sil_kept=500)
    for v in vocal_files:
        done = d / f".{v.stem}.done"
        if done.exists():
            continue
        log(f"[slice] {v.name}")
        audio, _ = librosa.load(str(v), sr=32000, mono=True)
        for chunk, start, _end in slicer.slice(audio):
            peak = np.abs(chunk).max()
            if peak < 1e-3:
                continue
            if peak > 1:
                chunk, peak = chunk / peak, 1.0
            chunk = chunk / peak * 0.9 * 0.25 + chunk * 0.75  # GPT-SoVITS slicer default: 25% peak-normalized to 0.9
            sf.write(d / f"{v.stem.removesuffix('_vocals')}_{start:010d}.wav", chunk, 32000, subtype="PCM_16")
        done.touch()
    return sorted(d.glob("*.wav"))


def stage_transcribe(clips: list[Path], raw: Path, lang: str) -> dict:
    cache = raw / "asr.json"
    asr = json.loads(cache.read_text(encoding="utf-8")) if cache.exists() else {}
    todo = [c for c in clips if c.name not in asr]
    if todo:
        from faster_whisper import WhisperModel

        model = WhisperModel(ASR_MODEL, device="cuda", compute_type="float16")
        for i, c in enumerate(todo):
            segs, _ = model.transcribe(str(c), language=lang, beam_size=5, condition_on_previous_text=False, vad_filter=False)
            segs = list(segs)
            asr[c.name] = {
                "text": " ".join(s.text.strip() for s in segs).strip(),
                "logprob": min((s.avg_logprob for s in segs), default=-9.0),
                "no_speech": max((s.no_speech_prob for s in segs), default=1.0),
                "compression": max((s.compression_ratio for s in segs), default=0.0),
            }
            if i % 200 == 0:
                log(f"[transcribe] {i}/{len(todo)}")
                cache.write_text(json.dumps(asr), encoding="utf-8")
        cache.write_text(json.dumps(asr), encoding="utf-8")
        del model
        torch.cuda.empty_cache()
    return asr


def stage_filter(clips: list[Path], asr: dict, voice: str | None, raw: Path):
    """Return [(clip, text, reason_or_None)] with per-clip measurements cached in raw/metrics.json."""
    from laughter import LaughterDetector
    from voice_eval import SpeakerEncoder, centroid

    cache = raw / "metrics.json"
    metrics = json.loads(cache.read_text(encoding="utf-8")) if cache.exists() else {}
    todo = [c for c in clips if c.name not in metrics]
    if todo:
        enc = SpeakerEncoder()
        cent = centroid(enc, ROOT / "data/voices" / voice, n=80) if voice else None
        laugh = LaughterDetector()
        for i, c in enumerate(todo):
            metrics[c.name] = {
                "duration": sf.info(str(c)).duration,
                "speaker": float(enc.embed(c) @ cent) if cent is not None else None,
                "laughter": laugh.score(c),
            }
            if i % 200 == 0:
                log(f"[measure] {i}/{len(todo)}")
        cache.write_text(json.dumps(metrics), encoding="utf-8")

    sims = [m["speaker"] for m in metrics.values() if m["speaker"] is not None]
    # Speaker threshold: absolute floor, or the 10th percentile if this source is generally less similar.
    sim_min = min(0.6, float(np.percentile(sims, 10))) if sims else None
    out = []
    for c in clips:
        m, a = metrics[c.name], asr.get(c.name, {})
        text, words = a.get("text", ""), len(a.get("text", "").split())
        dur = m["duration"]
        reason = (
            "too short" if dur < 2.0 else
            "too long" if dur > 12.0 else
            "no text" if words < 2 else
            "not speech" if a["no_speech"] > 0.5 else
            "low ASR confidence" if a["logprob"] < -0.8 else
            "ASR repetition" if a["compression"] > 2.4 else
            "odd speaking rate" if not 1.0 <= words / dur <= 5.0 else
            "other speaker / character voice" if sim_min is not None and m["speaker"] < sim_min else
            "laughter" if m["laughter"] > 0.25 else
            None
        )
        out.append((c, text, reason))
    return out, sim_min


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("name", help="output dataset name (data/voices/<name>)")
    ap.add_argument("sources", nargs="+", help="YouTube URLs or local audio files")
    ap.add_argument("--voice", help="existing voice dataset to compare speaker similarity against (e.g. fauna)")
    ap.add_argument("--speaker", help="speaker label in the list file (default: from config/voices.json)")
    ap.add_argument("--lang", default="en")
    a = ap.parse_args()

    raw = ROOT / "data/raw" / a.name
    raw.mkdir(parents=True, exist_ok=True)
    files = stage_download(a.sources, raw)
    chunks = stage_chunk(files, raw)
    vocals = stage_separate(chunks, raw)
    stems = {v.stem.removesuffix("_vocals") for v in vocals}
    clips = [c for c in stage_slice(vocals, raw) if c.stem.rsplit("_", 1)[0] in stems]
    asr = stage_transcribe(clips, raw, a.lang)
    results, sim_min = stage_filter(clips, asr, a.voice, raw)

    speaker = a.speaker
    if not speaker:
        voices = json.loads((ROOT / "config/voices.json").read_text(encoding="utf-8"))
        speaker = voices.get(a.voice or "", {}).get("name", a.name).replace(" ", "")
    out = ROOT / "data/voices" / a.name
    shutil.rmtree(out / "audios", ignore_errors=True)
    (out / "audios").mkdir(parents=True)
    lines, reasons, kept_seconds = [], {}, 0.0
    for clip, text, reason in results:
        if reason:
            reasons[reason] = reasons.get(reason, 0) + 1
            continue
        shutil.copy2(clip, out / "audios" / clip.name)
        lines.append(f"{clip.name}|{speaker}|{a.lang.upper()}|{text}")
        kept_seconds += sf.info(str(clip)).duration
    (out / f"{a.name}.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")
    report = {"sources": a.sources, "clips": len(results), "kept": len(lines), "kept_minutes": round(kept_seconds / 60, 1),
              "speaker_threshold": sim_min, "dropped": dict(sorted(reasons.items(), key=lambda r: -r[1]))}
    (out / "report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    log(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
