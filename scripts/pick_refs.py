"""List candidate GPT-SoVITS reference clips (3-10 s) from a VITS-format dataset.

Usage: python pick_refs.py <voice_dir> [count]
  voice_dir contains <name>.txt (file|speaker|lang|text) and audios/.
Prints clips ranked by: duration near 6 s, full sentence, low silence.
"""
import sys
from pathlib import Path

import numpy as np
import soundfile as sf


def load_listing(voice_dir: Path):
    """Yield (wav_path, lang, text) for every clip in the dataset listing."""
    listing = next(voice_dir.glob("*.txt"))
    for line in listing.read_text(encoding="utf-8").splitlines():
        parts = line.split("|", 3)
        if len(parts) != 4:
            continue
        name, _spk, lang, text = parts
        wav = voice_dir / "audios" / name
        if wav.exists():
            yield wav, lang, text.strip()


def rank(voice_dir: Path):
    """Return [(score, duration, silence_ratio, wav, lang, text)], best first."""
    rows = []
    for wav, lang, text in load_listing(voice_dir):
        info = sf.info(str(wav))
        dur = info.duration
        if not 3.0 <= dur <= 10.0:
            continue
        audio, _ = sf.read(str(wav), dtype="float32", always_2d=True)
        mono = audio.mean(axis=1)
        frame = max(1, info.samplerate // 50)
        rms = np.sqrt(np.convolve(mono**2, np.ones(frame) / frame, mode="valid"))[::frame]
        silent = float((rms < 0.01).mean()) if len(rms) else 1.0
        sentence = text.endswith((".", "!", "?"))
        score = abs(dur - 6.0) + silent * 6 + (0 if sentence else 1.5) + (0 if len(text) > 25 else 1)
        rows.append((score, dur, silent, wav, lang, text))
    rows.sort(key=lambda r: r[0])
    return rows


def main() -> None:
    voice_dir = Path(sys.argv[1])
    count = int(sys.argv[2]) if len(sys.argv) > 2 else 8
    for score, dur, silent, wav, lang, text in rank(voice_dir)[:count]:
        print(f"{score:5.2f} {dur:4.1f}s sil={silent:.2f} {wav.name}|{lang}|{text}")


if __name__ == "__main__":
    main()
