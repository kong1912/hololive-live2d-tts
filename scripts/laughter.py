"""Laughter detection with an AudioSet classifier (AST), for picking calm references and filtering training data.

  python scripts/laughter.py dataset <voice>        score every clip -> data/voices/<voice>/laughter.json
  python scripts/laughter.py files a.wav b.wav ...  print scores

Score = highest probability among AudioSet's laughter classes over 2 s windows (0..1). Above ~0.3 is audible laughter.
The model (MIT/ast-finetuned-audioset-10-10-0.4593, ~350 MB) downloads on first use.
"""
import json
import sys
from pathlib import Path

import torch
import torchaudio

ROOT = Path(__file__).resolve().parent.parent
MODEL = "MIT/ast-finetuned-audioset-10-10-0.4593"
LAUGH_CLASSES = ("Laughter", "Giggle", "Chuckle, chortle", "Snicker", "Belly laugh", "Baby laughter")


class LaughterDetector:
    def __init__(self, device: str = "cuda" if torch.cuda.is_available() else "cpu"):
        from transformers import ASTFeatureExtractor, ASTForAudioClassification

        self.fe = ASTFeatureExtractor.from_pretrained(MODEL)
        self.model = ASTForAudioClassification.from_pretrained(MODEL).to(device).eval()
        labels = self.model.config.id2label
        self.idx = [i for i, name in labels.items() if name in LAUGH_CLASSES]
        self.device = device

    @torch.no_grad()
    def score(self, path: Path, window: float = 2.0, hop: float = 1.0) -> float:
        wav, sr = torchaudio.load(str(path))
        wav = torchaudio.functional.resample(wav.mean(0), sr, 16000)
        n, w, h = len(wav), int(window * 16000), int(hop * 16000)
        chunks = [wav[i:i + w] for i in range(0, max(1, n - w + h), h)] or [wav]
        feats = self.fe([c.numpy() for c in chunks], sampling_rate=16000, return_tensors="pt").input_values.to(self.device)
        probs = torch.sigmoid(self.model(feats).logits)[:, self.idx]
        return float(probs.max())


def main():
    mode, args = sys.argv[1], sys.argv[2:]
    det = LaughterDetector()
    if mode == "dataset":
        voice = args[0]
        clips = sorted((ROOT / "data/voices" / voice / "audios").glob("*.wav"))
        scores = {}
        for i, c in enumerate(clips):
            scores[c.name] = round(det.score(c), 4)
            if i % 100 == 0:
                print(f"{i}/{len(clips)}", flush=True)
        out = ROOT / "data/voices" / voice / "laughter.json"
        out.write_text(json.dumps(scores, indent=0), encoding="utf-8")
        vals = sorted(scores.values())
        share = sum(v > 0.3 for v in vals) / len(vals)
        print(f"{voice}: {len(vals)} clips, {100 * share:.0f}% with laughter > 0.3, median {vals[len(vals) // 2]:.3f} -> {out}")
    else:
        for f in args:
            print(f"{det.score(Path(f)):.3f}  {f}")


if __name__ == "__main__":
    main()
