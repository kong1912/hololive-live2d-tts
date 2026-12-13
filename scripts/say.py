"""Synthesize one line with the local GPT-SoVITS server.

Usage: python scripts/say.py <voice> "<text>" [out.wav] [--lang en|ja|zh] [--speed 1.0]
Voices are defined in config/voices.json. The server must be running (start-tts.ps1).
"""
import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))  # works with python -I too
from tts_client import ROOT, load_voice, set_weights, synthesize  # noqa: E402


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("voice")
    ap.add_argument("text")
    ap.add_argument("out", nargs="?")
    ap.add_argument("--lang", default="en")
    ap.add_argument("--speed", type=float, default=1.0)
    a = ap.parse_args()
    v = load_voice(a.voice)
    set_weights(v["gpt_weights"], v["sovits_weights"])
    out = Path(a.out) if a.out else ROOT / "output" / f"{a.voice}.wav"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(synthesize(a.text, v["ref_audio"], v["prompt_text"], v["prompt_lang"], a.lang, a.speed))
    print(out)


if __name__ == "__main__":
    main()
