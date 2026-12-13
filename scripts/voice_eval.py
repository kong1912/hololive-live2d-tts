"""Score GPT-SoVITS output for a voice: speaker similarity + intelligibility.

Run with the GPT-SoVITS venv while the API server (start-tts.ps1) is running:
  vendor/GPT-SoVITS/.venv/Scripts/python.exe scripts/voice_eval.py refs  <voice> [--candidates 12]
  vendor/GPT-SoVITS/.venv/Scripts/python.exe scripts/voice_eval.py model <voice> [--gpt X.ckpt --sovits Y.pth] [--tag name]

  refs   tries the top-N reference clips (by pick_refs heuristics) and ranks them.
  model  scores the current voices.json reference, optionally after loading fine-tuned weights
         (--gpt/--sovits; default: the voice's weights from voices.json).

Similarity = cosine between ERes2NetV2 speaker embeddings of the output and the mean
embedding of 40 real dataset clips (the same model GPT-SoVITS v2Pro uses). Higher is better.
WER = word error rate of faster-whisper (base.en) on the output vs the input text. Lower is better.
Audio samples are written to output/voice_eval/<voice>/ so you can listen.
"""
import argparse
import json
import random
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
GSV = ROOT / "vendor" / "GPT-SoVITS"
sys.path[:0] = [str(GSV), str(GSV / "GPT_SoVITS" / "eres2net"), str(Path(__file__).parent)]

import numpy as np  # noqa: E402
import torch  # noqa: E402
import torchaudio  # noqa: E402

from pick_refs import load_listing, rank  # noqa: E402
from tts_client import load_voice, set_weights, synthesize  # noqa: E402

SENTENCES = [
    "Okay chat, I have to tell you something really important, so listen carefully.",
    "Wait, what was that? Did you guys hear that noise just now?",
    "Thank you so much for watching today, I had a lot of fun. See you next time!",
]


class SpeakerEncoder:
    def __init__(self):
        from ERes2NetV2 import ERes2NetV2
        import kaldi as Kaldi

        self.kaldi = Kaldi
        state = torch.load(GSV / "GPT_SoVITS/pretrained_models/sv/pretrained_eres2netv2w24s4ep4.ckpt", map_location="cpu", weights_only=False)
        self.model = ERes2NetV2(baseWidth=24, scale=4, expansion=4)
        self.model.load_state_dict(state)
        self.model.eval().cuda()

    def embed(self, path: Path) -> np.ndarray:
        wav, sr = torchaudio.load(str(path))
        wav = torchaudio.functional.resample(wav.mean(0, keepdim=True), sr, 16000).cuda()
        with torch.no_grad():
            feat = self.kaldi.fbank(wav, num_mel_bins=80, sample_frequency=16000, dither=0).unsqueeze(0)
            emb = self.model.forward3(feat)[0].float().cpu().numpy()
        return emb / np.linalg.norm(emb)


def centroid(enc: SpeakerEncoder, voice_dir: Path, n=40) -> np.ndarray:
    clips = [w for w, _, _ in load_listing(voice_dir)]
    random.Random(0).shuffle(clips)
    embs = [enc.embed(w) for w in clips[:n]]
    c = np.mean(embs, axis=0)
    return c / np.linalg.norm(c)


def wer(ref: str, hyp: str) -> float:
    norm = lambda s: re.sub(r"[^a-z0-9' ]", " ", s.lower()).split()
    r, h = norm(ref), norm(hyp)
    d = list(range(len(h) + 1))
    for i in range(1, len(r) + 1):
        prev, d[0] = d[0], i
        for j in range(1, len(h) + 1):
            prev, d[j] = d[j], min(d[j] + 1, d[j - 1] + 1, prev + (r[i - 1] != h[j - 1]))
    return d[len(h)] / max(1, len(r))


def score(enc, cent, asr, ref: Path, prompt: str, out_dir: Path, tag: str):
    sims, wers = [], []
    for i, s in enumerate(SENTENCES):
        out = out_dir / f"{tag}_{i + 1}.wav"
        out.write_bytes(synthesize(s, ref, prompt, seed=1234))
        sims.append(float(enc.embed(out) @ cent))
        segs, _ = asr.transcribe(str(out))
        wers.append(wer(s, " ".join(x.text for x in segs)))
    return float(np.mean(sims)), float(np.mean(wers))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("mode", choices=["refs", "model"])
    ap.add_argument("voice")
    ap.add_argument("--candidates", type=int, default=12)
    ap.add_argument("--gpt")
    ap.add_argument("--sovits")
    ap.add_argument("--tag", default="model")
    a = ap.parse_args()

    from faster_whisper import WhisperModel

    voice_dir = ROOT / "data/voices" / a.voice
    out_dir = ROOT / "output/voice_eval" / a.voice
    out_dir.mkdir(parents=True, exist_ok=True)
    enc = SpeakerEncoder()
    cent = centroid(enc, voice_dir)
    asr = WhisperModel("base.en", device="cpu", compute_type="int8")

    results = []
    if a.mode == "refs":
        v = load_voice(a.voice)  # rank references with the voice's own (fine-tuned, if any) weights
        set_weights(v["gpt_weights"], v["sovits_weights"])
        # Cheap pre-screen: of the 60 cleanest clips, keep the ones that sound most like the speaker's average.
        pool = [(float(enc.embed(wav) @ cent), wav, text) for _, _, _, wav, _, text in rank(voice_dir)[:60]]
        pool.sort(key=lambda p: -p[0])
        for ref_sim, wav, text in pool[: a.candidates]:
            sim, w = score(enc, cent, asr, wav, text, out_dir, wav.stem)
            results.append({"ref": str(wav.relative_to(ROOT)).replace("\\", "/"), "prompt_text": text, "sim": sim, "wer": w, "ref_sim": ref_sim})
            print(f"sim={sim:.3f} wer={w:.2f} ref_sim={ref_sim:.3f} {wav.name}: {text[:60]}", flush=True)
    else:
        v = load_voice(a.voice)
        set_weights(a.gpt or v["gpt_weights"], a.sovits or v["sovits_weights"])
        sim, w = score(enc, cent, asr, Path(v["ref_audio"]), v["prompt_text"], out_dir, a.tag)
        results.append({"tag": a.tag, "gpt": a.gpt, "sovits": a.sovits, "sim": sim, "wer": w})
        print(f"[{a.tag}] sim={sim:.3f} wer={w:.2f}", flush=True)

    # Combined score: similarity matters most, but an unintelligible voice is useless.
    for r in results:
        r["score"] = r["sim"] - 0.5 * r["wer"]
    results.sort(key=lambda r: -r["score"])
    (out_dir / f"{a.mode}_{a.tag if a.mode == 'model' else 'ranking'}.json").write_text(json.dumps(results, indent=2), encoding="utf-8")
    print(json.dumps(results[0], indent=2))


if __name__ == "__main__":
    main()
